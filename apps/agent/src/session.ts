import {
  ACTIONS,
  type AgentHandshake,
  type AgentMessage,
  type Assertion,
  answerHello,
  type Channel,
  createPaths,
  decodeFrame,
  decodeMessage,
  encodeControlFrame,
  encodeMessage,
  FEATURE_DIRECT,
  FEATURE_ICE,
  FEATURES_HINT,
  type Fetch,
  type FileChunk,
  fetchIceServers,
  fromBase64Url,
  type Identity,
  type PathName,
  type PhoneMessage,
  ProtocolError,
  parseHello,
  SYSTEM_HINT,
  type SystemInfo,
  signToken,
  type ToConn,
  toBase64Url,
  toHex,
  unlockChallenge,
} from '@copy-pasta/protocol'
import type { Activity } from './activity.ts'
import type { Clipboard, HistoryText } from './clipboard.ts'
import { createDesktopControl } from './desktopctl.ts'
import { createDeviceControl, deviceFeatures, type Roster } from './devicectl.ts'
import { createDirectControl } from './direct.ts'
import { fitsMessage } from './fits.ts'
import type { Inbox } from './inbox.ts'
import { linkSpeed } from './live.ts'
import { errorCode, type Logger } from './log.ts'
import type { openSource } from './outbox.ts'
import { type Pairing, TOKEN_TTL_MS } from './pairing.ts'
import type { Power } from './power.ts'
import { createPushControl, type PushHub, pushFeatures } from './pushctl.ts'
import type { DirectHost } from './rtc.ts'
import type { Device, DeviceStore } from './store.ts'
import type { Laptop } from './system.ts'
import { createTermControl } from './termctl.ts'
import type { Terminals } from './terminals.ts'
import type { Timers } from './timers.ts'
import { createTransfers, type Held, type SendJob } from './transfers.ts'
import { type OwnTurn, turnServer } from './turnlogin.ts'
import type { Verifier } from './webauthn.ts'
import type { Windows } from './window.ts'

const TERM_TEXT_FEATURE = 'term.text'
const TERM_TYPED_FEATURE = 'term.typed'
export const HANDSHAKE_MS = 15_000
const MAX_QUEUED_FRAMES = 256
const MAX_QUEUED_BYTES = 5 * 1024 * 1024
const MAX_UNLOCK_FAILURES = 5
const ICE_TOKEN_MS = 60_000
// The token of the laptop for /api/ice. A phone has a device id of 22 random characters, so no phone can have this one, and a phone gets STUN only.
const ICE_SUB = 'device:laptop'

const GUARDED = new Set([
  'term.output',
  'term.opened',
  'clip.value',
  'clip.list',
  'clip.text',
  'term.text',
  'status.info',
  'screen.part',
  'screen.image',
  'mon.list',
  'desk.state',
  'live.part',
  'live.image',
  'dev.list',
  'term.owners',
  'activity.list',
  'file.offer',
  'file.chunk',
  'direct.answer',
  'direct.ice',
  'ice.list',
  'ask.list',
  'ask.new',
  'rules.list',
  'claude.list',
  'answers.list',
  'ask.wheres',
])
const PASSIVE = new Set([
  'file.ack',
  'file.chunk',
  'file.done',
  'file.cancel',
  'sys.get',
  'features.get',
  'status.get',
  'screen.get',
  'mon.get',
  'desk.get',
  'mon.shot',
  'live.start',
  'live.stop',
  'live.ack',
  'dev.get',
  'term.who',
  'activity.get',
  'direct.offer',
  'ice.get',
  'direct.ice',
  'direct.ready',
  'direct.back',
  'push.get',
  'ask.get',
  'rules.get',
  'claude.get',
  'answers.get',
  'ask.where',
])

export type Live = {
  key: string
  device: Device
  end(reason: string): void
  announce(): Promise<void>
  windowEnded(): void
  isUnlocked(): boolean
  unlockedAt(): number
  sendText(text: string, secret: boolean): Promise<void>
  sendFile(path: string): Promise<SendJob>
  adopt(held: Held): Promise<boolean>
}

export type SessionCtx = {
  identity: Identity
  config: { origin: string; relaySecret: string }
  rpId: string
  host: string
  devices: DeviceStore
  windows: Windows
  terminals: Terminals
  clipboard: Clipboard
  power: Power
  system: SystemInfo
  laptop?: Laptop | undefined
  // Absent when the laptop keeps no device list or log, so that the features are not listed.
  roster?: Roster | undefined
  activity?: Activity | undefined
  // WebRTC for the direct path. Absent when the laptop cannot do it, so that the feature is not listed.
  direct?:
    | { host: DirectHost; fetch: Fetch; turn?: (() => Promise<OwnTurn | undefined>) | undefined }
    | undefined
  // Absent when the laptop has no push key, so that notifications and approvals are not listed.
  push?: PushHub | undefined
  // Whether this device may unlock the laptop from the Screen tab.
  mayUnlock(deviceId: string): boolean
  inbox: Inbox
  openSource: typeof openSource
  pairing: Pairing
  verifier: Verifier
  timers: Timers
  log: Logger
  publish(conn: Uint8Array, message: ToConn): Promise<void>
  ready(live: Live): void
  unlocked(live: Live): void
  keep(deviceId: string, held: Held[]): void
  ended(key: string): void
}

export type Target = { kind: 'device'; device: Device } | { kind: 'pair'; id: string }

export type Session = {
  finished(): boolean
  push(frame: Uint8Array): void
  end(reason: string, tellRelay?: boolean): void
}

export function createSession(ctx: SessionCtx, conn: Uint8Array, target: Target): Session {
  const { log, timers } = ctx
  const key = toHex(conn)
  const who = target.kind === 'device' ? { device: target.device.name } : {}
  const queue: Uint8Array[] = []
  let queuedBytes = 0
  let draining = false
  let closed = false
  let finished = false
  // Set when a device has finished its handshake; from then on its actions go to the activity log.
  let audited: Device | undefined
  let cleanup: () => void = () => undefined
  const cancelTimer = timers.after(HANDSHAKE_MS, () => end('handshake timeout'))
  // Frames come over the relay and, once the phone has set up a direct path, over that too.
  // How the phone is reached now; the live view paces itself by it.
  let path: PathName = 'relay'
  const paths = createPaths({
    relay: (data) => ctx.publish(conn, { event: 'data', data }),
    deliver: (frame) => enqueue(frame),
    schedule: (task, ms) => timers.after(ms, task),
    failed: () => end('direct path failed'),
  })
  let onFrame: (frame: Uint8Array) => Promise<void> =
    target.kind === 'device'
      ? (frame) => onHello(target.device, frame)
      : (frame) => onPair(target.id, frame)

  const publishControl = (value: object) =>
    ctx.publish(conn, { event: 'data', data: encodeControlFrame(value) })

  // Never pass contents: no text, no file names, no links beyond the host. See docs/protocol.md.
  function audit(action: string, detail = ''): Promise<void> | undefined {
    return ctx.activity?.record(audited as Device, action, detail)
  }

  function end(reason: string, tellRelay = true): void {
    if (closed) return
    closed = true
    if (audited) void audit(ACTIONS.disconnected)
    cancelTimer()
    queue.length = 0
    queuedBytes = 0
    cleanup()
    ctx.ended(key)
    if (tellRelay) ctx.publish(conn, { event: 'close' }).catch(() => undefined)
    log('session.end', { reason, ...who })
  }

  async function controlValue(frame: Uint8Array): Promise<unknown> {
    const parsed = decodeFrame(frame)
    if (parsed.kind !== 0) throw new ProtocolError('unexpected frame')
    return parsed.value
  }

  async function onPair(id: string, frame: Uint8Array): Promise<void> {
    finished = true
    const value = await controlValue(frame)
    cancelTimer()
    const reply = await ctx.pairing.request(id, value, () => !closed)
    if (!reply) throw new ProtocolError('invalid pairing request')
    await publishControl(reply)
    end('paired')
  }

  async function onHello(device: Device, frame: Uint8Array): Promise<void> {
    const value = await controlValue(frame)
    const hello = parseHello(value)
    if (hello.deviceId !== device.id) throw new ProtocolError('wrong device')
    const handshake = await answerHello(ctx.identity, fromBase64Url(device.deviceKey), value)
    onFrame = (next) => onFinish(device, handshake, next)
    await publishControl(handshake.welcome)
  }

  async function onFinish(
    device: Device,
    handshake: AgentHandshake,
    frame: Uint8Array,
  ): Promise<void> {
    const value = await controlValue(frame)
    const done = await handshake.finish(value)
    if (!ctx.devices.get(device.id)) throw new ProtocolError('device revoked')
    cancelTimer()
    finished = true
    audited = device
    const live = becomeReady(device, done.channel, done.transcript)
    onFrame = live.onFrame
    cleanup = live.cleanup
    ctx.ready(live.handle)
    void audit(ACTIONS.connected)
    log('session.ready', who)
    await live.handle.announce()
    if (live.handle.isUnlocked()) ctx.unlocked(live.handle)
  }

  function becomeReady(device: Device, channel: Channel, transcript: Uint8Array) {
    let current = device
    let unlockedAt = 0
    let failures = 0
    let tail: Promise<unknown> = Promise.resolve()

    function post(message: AgentMessage | FileChunk): Promise<void> {
      if (closed) return Promise.resolve()
      if (GUARDED.has(message.t) && !ctx.windows.isOpen(current.id)) return Promise.resolve()
      const sealed = tail.then(async () => ({
        published: Promise.resolve(paths.send(await channel.seal(encodeMessage(message)))),
      }))
      tail = sealed.then(
        () => undefined,
        () => undefined,
      )
      return sealed
        .then(({ published }) => published)
        .catch((error: unknown) => {
          log('session.send_failed', { code: errorCode(error) })
          end('send failed')
        })
    }

    const control = createTermControl({
      terminals: ctx.terminals,
      allowed: () => !closed && ctx.windows.isOpen(current.id),
      owner: current.id,
      audit: (action, detail) => void audit(action, detail),
      post,
    })
    const deviceControl = createDeviceControl({
      roster: ctx.roster,
      activity: ctx.activity,
      terminals: ctx.terminals,
      devices: ctx.devices,
      self: { id: current.id, name: current.name },
      post,
    })
    // A passkey check outside the unlock, as for an Approve. Failures count with the unlock failures.
    async function verifyFresh(assertion: Assertion, challenge: string): Promise<boolean> {
      const counter = await ctx.verifier.authenticate({
        response: assertion,
        challenge,
        origin: ctx.config.origin,
        rpId: ctx.rpId,
        credential: {
          id: current.credentialId,
          publicKey: fromBase64Url(current.credentialPublicKey),
          counter: current.counter,
        },
      })
      if (closed || !ctx.devices.get(current.id)) return false
      if (counter === undefined) {
        return false
      }
      await ctx.devices.setCounter(current.id, counter)
      current = { ...current, counter }
      return true
    }

    // Called after the phone got the error, as the unlock does.
    function passkeyFailed(): void {
      failures += 1
      log('unlock.failed', who)
      if (failures >= MAX_UNLOCK_FAILURES) end('too many failed unlocks')
    }

    const pushControl = createPushControl({
      hub: ctx.push,
      self: current,
      audit: (action, detail) => void audit(action, detail),
      now: timers.now,
      verify: verifyFresh,
      failed: passkeyFailed,
      post,
    })
    const transfers = createTransfers({
      inbox: ctx.inbox,
      openSource: ctx.openSource,
      post,
      log,
      audit: (action, detail) => void audit(action, detail),
    })

    const { direct } = ctx
    // The relay's list is asked for with a token that only the laptop can make, and that is the only one it gives TURN to.
    const relayList = (from: NonNullable<typeof direct>) => async () =>
      fetchIceServers(
        from.fetch,
        ctx.config.origin,
        await signToken(ctx.config.relaySecret, { sub: ICE_SUB, exp: timers.now() + ICE_TOKEN_MS }),
      )
    const directControl = createDirectControl({
      direct: direct && {
        host: direct.host,
        servers: relayList(direct),
        // The phone gets its TURN login from this laptop, never from the relay: the relay cannot know that a device was
        // removed, and the laptop does. With the home TURN server that is a login made here for this phone. With another
        // TURN server it is the login that the relay made for the laptop, which only an unlocked paired phone is handed.
        phoneServers: async () => {
          const own = await direct.turn?.()
          const relay = await relayList(direct)()
          if (!own) return relay
          return [
            ...relay.filter((server) => server.username === undefined),
            turnServer(own, current.id, timers.now()),
          ]
        },
      },
      paths,
      onPath: (next) => {
        path = next
      },
      post,
      log,
    })
    paths.onStall(() => directControl.stalled())

    // Reading terminal text needs only tmux, so every agent has it.
    const features = (): readonly string[] => [
      ...(ctx.laptop?.features ?? []),
      TERM_TEXT_FEATURE,
      TERM_TYPED_FEATURE,
      ...deviceFeatures(ctx),
      ...(ctx.direct ? [FEATURE_DIRECT, FEATURE_ICE] : []),
      ...pushFeatures(ctx),
    ]
    const desktopControl = createDesktopControl({
      laptop: () => ctx.laptop,
      allowed: () => !closed && ctx.windows.isOpen(current.id),
      mayUnlock: () => ctx.mayUnlock(current.id),
      post,
      log,
      who,
      audit: (action, detail) => void audit(action, detail),
      timers,
      speed: () => linkSpeed(path),
    })

    function unsupported(re: string): Promise<void> {
      return post({ t: 'error', code: 'unsupported', message: 'this laptop cannot do that', re })
    }

    async function announce(): Promise<void> {
      if (!ctx.windows.isOpen(current.id)) {
        await post({ t: 'state', unlocked: false, host: ctx.host, terms: [] })
        return
      }
      const token = await signToken(ctx.config.relaySecret, {
        sub: `device:${current.id}`,
        exp: timers.now() + TOKEN_TTL_MS,
      })
      await post({
        t: 'state',
        unlocked: true,
        host: ctx.host,
        terms: ctx.terminals.list(),
        token,
      })
      if (ctx.system.os !== 'wsl') await post(SYSTEM_HINT)
      await post(FEATURES_HINT)
    }

    async function unlock(message: Extract<PhoneMessage, { t: 'unlock' }>): Promise<void> {
      const challenge = toBase64Url(await unlockChallenge(transcript))
      const counter = await ctx.verifier.authenticate({
        response: message.assertion,
        challenge,
        origin: ctx.config.origin,
        rpId: ctx.rpId,
        credential: {
          id: current.credentialId,
          publicKey: fromBase64Url(current.credentialPublicKey),
          counter: current.counter,
        },
      })
      if (closed || !ctx.devices.get(current.id)) return
      if (counter === undefined) {
        failures += 1
        log('unlock.failed', who)
        await post({ t: 'error', code: 'unlock_failed', message: 'unlock was refused' })
        if (failures >= MAX_UNLOCK_FAILURES) end('too many failed unlocks')
        return
      }
      await ctx.devices.setCounter(current.id, counter)
      current = { ...current, counter }
      failures = 0
      ctx.windows.unlock(current.id)
      unlockedAt = timers.now()
      log('unlock.ok', who)
      void audit(ACTIONS.unlocked)
      await announce()
      ctx.unlocked(handle)
    }

    function clipboardFailed(error: unknown, message: string, re: string): Promise<void> {
      log('clip.failed', { code: errorCode(error) })
      return post({ t: 'error', code: 'clipboard', message, re })
    }

    async function route(
      message: Exclude<PhoneMessage, { t: 'unlock' }> | FileChunk,
    ): Promise<void> {
      switch (message.t) {
        case 'lock':
          ctx.windows.lock(current.id)
          return
        case 'clip.set':
          try {
            await ctx.clipboard.set(message.text, message.secret)
          } catch (error) {
            return clipboardFailed(error, 'could not write the clipboard', message.re)
          }
          void audit(ACTIONS.clipboardWritten)
          return post({ t: 'ok', re: message.re })
        case 'clip.get': {
          let value: { text: string; secret: boolean }
          try {
            value = await ctx.clipboard.get()
          } catch (error) {
            return clipboardFailed(error, 'could not read the clipboard', message.re)
          }
          void audit(ACTIONS.clipboardRead)
          if (!fitsMessage(value.text)) {
            return post({
              t: 'error',
              code: 'too_large',
              message: 'the clipboard is larger than 64 KiB',
              re: message.re,
            })
          }
          return post({ t: 'clip.value', text: value.text, secret: value.secret, re: message.re })
        }
        case 'clip.history': {
          try {
            const { state, items } = await ctx.clipboard.history()
            void audit(ACTIONS.clipboardHistory)
            return post({ t: 'clip.list', re: message.re, state, items })
          } catch (error) {
            return clipboardFailed(error, 'could not read the clipboard history', message.re)
          }
        }
        case 'clip.item': {
          let found: HistoryText
          try {
            found = await ctx.clipboard.historyItem(message.id)
          } catch (error) {
            return clipboardFailed(error, 'could not read the clipboard history', message.re)
          }
          const { re } = message
          void audit(ACTIONS.clipboardHistory)
          if (found.status === 'gone') {
            return post({
              t: 'error',
              code: 'gone',
              message: 'that item is no longer in the history',
              re,
            })
          }
          if (found.status === 'not_text') {
            return post({ t: 'error', code: 'not_text', message: 'that item is not text', re })
          }
          if (found.status === 'large' || !fitsMessage(found.text)) {
            return post({
              t: 'error',
              code: 'too_large',
              message: 'the item is larger than 64 KiB',
              re,
            })
          }
          return post({ t: 'clip.text', re, text: found.text })
        }
        case 'sys.get':
          return post({ t: 'sys.info', re: message.re, ...ctx.system })
        case 'features.get':
          // The Windows helper may have been installed, or a PIN stored, since the last look.
          await ctx.laptop?.refresh?.()
          return post({ t: 'features.info', re: message.re, features: [...features()] })
        case 'status.get': {
          if (!ctx.laptop || !features().includes('status')) return unsupported(message.re)
          let status: Awaited<ReturnType<Laptop['status']['read']>>
          try {
            status = await ctx.laptop.status.read()
          } catch (error) {
            log('status.failed', { code: errorCode(error) })
            return post({
              t: 'error',
              code: 'failed',
              message: 'could not read the laptop status',
              re: message.re,
            })
          }
          return post({ t: 'status.info', re: message.re, ...status })
        }
        case 'link.open': {
          if (!ctx.laptop || !features().includes('link')) return unsupported(message.re)
          try {
            await ctx.laptop.links.open(message.url)
          } catch (error) {
            log('link.failed', { code: errorCode(error) })
            return post({
              t: 'error',
              code: 'failed',
              message: 'could not open the link',
              re: message.re,
            })
          }
          const { host } = new URL(message.url)
          log('link.opened', { host, ...who })
          void audit(ACTIONS.linkOpened, host)
          return post({ t: 'ok', re: message.re })
        }
        case 'screen.get':
        case 'mon.get':
        case 'desk.get':
        case 'mon.shot':
        case 'live.start':
        case 'live.stop':
        case 'live.ack':
        case 'input.mouse':
        case 'input.click':
        case 'input.drag':
        case 'input.scroll':
        case 'input.text':
        case 'input.keys':
        case 'open.path':
        case 'open.place':
        case 'desk.unlock':
          return desktopControl.handle(message)
        case 'power': {
          if (!ctx.system.power.includes(message.action)) {
            return post({
              t: 'error',
              code: 'unsupported',
              message: 'this laptop cannot do that',
              re: message.re,
            })
          }
          log('power.requested', { action: message.action, ...who })
          // Written before the laptop shuts down.
          await audit(ACTIONS.power, message.action)
          await post({ t: 'ok', re: message.re })
          ctx.power.perform(message.action).catch((error: unknown) => {
            log('power.failed', { action: message.action, code: errorCode(error) })
          })
          return
        }
        case 'direct.offer':
        case 'ice.get':
        case 'direct.ice':
        case 'direct.ready':
        case 'direct.back':
          return directControl.handle(message)
        case 'dev.get':
        case 'dev.disconnect':
        case 'dev.remove':
        case 'term.who':
        case 'activity.get':
          return deviceControl.handle(message)
        case 'push.get':
        case 'push.set':
        case 'push.modes':
        case 'push.off':
        case 'ask.get':
        case 'ask.answer':
        case 'ask.begin':
        case 'ask.approve':
        case 'ask.session':
        case 'rules.get':
        case 'claude.get':
        case 'answers.get':
        case 'ask.where':
        case 'rule.begin':
        case 'rule.add':
        case 'rule.remove':
        case 'rule.revoke':
          return pushControl.handle(message)
        case 'term.open':
        case 'term.attach':
        case 'term.input':
        case 'term.resize':
        case 'term.detach':
        case 'term.kill':
        case 'term.read':
        case 'term.line':
        case 'term.typed':
          return control.handle(message)
        case 'file.offer':
        case 'file.ack':
        case 'file.done':
        case 'file.cancel':
        case 'file.chunk':
          return transfers.handle(message)
      }
    }

    async function dispatch(message: PhoneMessage | FileChunk): Promise<void> {
      if (message.t === 'unlock') return unlock(message)
      const re = 're' in message ? { re: message.re } : {}
      // The direct path may have to be given up after a lock, and a frame it lost sent again.
      if (message.t === 'direct.back') return directControl.handle(message)
      if (!ctx.windows.isOpen(current.id)) {
        if (message.t === 'direct.ice' || message.t === 'direct.ready') return
        return post({ t: 'error', code: 'locked', message: 'unlock first', ...re })
      }
      if (!PASSIVE.has(message.t)) ctx.windows.touch(current.id)
      try {
        await route(message)
      } catch (error) {
        log('session.handler_failed', { code: errorCode(error) })
        await post({ t: 'error', code: 'internal', message: 'internal error', ...re })
      }
    }

    function holdTransfers(): void {
      transfers
        .end()
        .then((held) => ctx.keep(current.id, held))
        .catch((error: unknown) => log('session.cleanup_failed', { code: errorCode(error) }))
    }

    const handle: Live = {
      key,
      device,
      end: (reason) => end(reason),
      announce,
      windowEnded() {
        desktopControl.forget()
        pushControl.forget()
        void audit(ACTIONS.locked)
        directControl.lock()
        control.detachAll()
        holdTransfers()
        announce()
      },
      isUnlocked: () => ctx.windows.isOpen(current.id),
      unlockedAt: () => unlockedAt,
      sendText: (text, secret) => post({ t: 'clip.value', text, secret }),
      sendFile: (path) => transfers.send(path),
      async adopt(held) {
        if (closed) return false
        await transfers.adopt(held)
        return true
      },
    }

    return {
      handle,
      onFrame: async (frame: Uint8Array) => {
        const plain = await channel.open(frame)
        await dispatch(decodeMessage(plain, 'phone'))
      },
      cleanup() {
        directControl.dispose()
        desktopControl.forget()
        pushControl.forget()
        control.detachAll()
        holdTransfers()
      },
    }
  }

  function enqueue(frame: Uint8Array): void {
    if (queue.length >= MAX_QUEUED_FRAMES || queuedBytes + frame.length > MAX_QUEUED_BYTES) {
      end('flood')
      return
    }
    queue.push(frame)
    queuedBytes += frame.length
    if (!draining) drain()
  }

  async function drain(): Promise<void> {
    draining = true
    for (let frame = queue.shift(); frame && !closed; frame = queue.shift()) {
      queuedBytes -= frame.length
      try {
        await onFrame(frame)
      } catch (error) {
        log('session.error', { code: errorCode(error) })
        end('error')
      }
    }
    draining = false
  }

  return {
    finished: () => finished,
    push: (frame) => paths.receive(frame),
    end,
  }
}
