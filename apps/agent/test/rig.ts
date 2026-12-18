import { generateKeyPairSync } from 'node:crypto'
import { join } from 'node:path'
import {
  type AgentMessage,
  type Channel,
  decodeFrame,
  decodeMessage,
  encodeControlFrame,
  encodeMessage,
  FEATURES_HINT,
  type FileChunk,
  generateIdentity,
  type Identity,
  type PhoneMessage,
  randomBytes,
  type SystemInfo,
  startPhone,
  type ToAgent,
  type ToConn,
  toBase64Url,
  toHex,
  unlockChallenge,
} from '@copy-pasta/protocol'
import { type Activity, openActivity } from '../src/activity.ts'
import { type Agent, createAgent } from '../src/agent.ts'
import { memoryHistoryStore, memoryRuleStore } from '../src/approvestore.ts'
import type { History, HistoryText } from '../src/clipboard.ts'
import { DesktopError } from '../src/desktop.ts'
import { createInbox, type Inbox } from '../src/inbox.ts'
import { makeLogger } from '../src/log.ts'
import { openSource } from '../src/outbox.ts'
import { openOwner } from '../src/owner.ts'
import { memoryPushStore } from '../src/pushstore.ts'
import type { Fs } from '../src/rulematch.ts'
import type { SessionCtx } from '../src/session.ts'
import type { LaptopStatus } from '../src/status.ts'
import { type Device, type DeviceStore, openDevices } from '../src/store.ts'
import { type Verifier, webauthn } from '../src/webauthn.ts'
import type { PushRequest } from '../src/webpush.ts'
import { FakeTerminals, FakeTimers } from './fakes.ts'
import { type CeremonyOptions, makePasskey, type Passkey } from './passkey.ts'
import { scratchDir } from './scratch.ts'

export const ORIGIN = 'https://paste.example.com'
export const RP_ID = 'paste.example.com'
export const SECRET = 'r'.repeat(40)

export class FakeClipboard {
  writes: { text: string; secret: boolean }[] = []
  value = { text: 'from the laptop', secret: false }
  failure: Error | undefined
  gate: Promise<void> | undefined
  reads = 0
  historyList: History = { state: 'available', items: [] }
  historyTexts = new Map<string, HistoryText>()
  historyReads = 0

  async get() {
    this.reads += 1
    await this.gate
    if (this.failure) throw this.failure
    return this.value
  }

  async set(text: string, secret: boolean) {
    if (this.failure) throw this.failure
    this.writes.push({ text, secret })
  }

  async history() {
    this.historyReads += 1
    await this.gate
    if (this.failure) throw this.failure
    return this.historyList
  }

  async historyItem(id: string) {
    this.historyReads += 1
    await this.gate
    if (this.failure) throw this.failure
    return this.historyTexts.get(id) ?? { status: 'gone' as const }
  }
}

export class FakePower {
  performed: string[] = []
  failure: Error | undefined
  done: Promise<void> = Promise.resolve()

  perform(action: string): Promise<void> {
    this.performed.push(action)
    this.done = this.failure ? Promise.reject(this.failure) : Promise.resolve()
    return this.done
  }
}

export class FakeLaptop {
  features: readonly string[]
  reads = 0
  opened: string[] = []
  statusValue: LaptopStatus = { uptime: 172_800, battery: { percent: 34, charging: true } }
  statusFailure: Error | undefined
  noteList: string[] = []
  notes = () => this.noteList
  linkFailure: Error | undefined
  status = {
    read: async () => {
      this.reads += 1
      if (this.statusFailure) throw this.statusFailure
      return this.statusValue
    },
  }
  links = {
    open: async (href: string) => {
      if (this.linkFailure) throw this.linkFailure
      this.opened.push(href)
    },
  }

  // Records what the phone asked for. The picture is a fake with the JPEG signature.
  shots = 0
  shotFailure: Error | undefined
  shotBytes = 10
  shotValue = {
    width: 1600,
    height: 900,
    left: -1920,
    top: 0,
    desktopWidth: 3840,
    desktopHeight: 1080,
  }
  actions: unknown[] = []
  actionGeometry: unknown[] = []
  actionFailure: Error | undefined
  // Which monitor each picture was asked for, and what the monitor list and the live view give.
  shotMonitors: (number | undefined)[] = []
  shotArea: { left: number; top: number; width: number; height: number } | undefined
  monitorList = [
    { id: 1, left: 0, top: 0, width: 1920, height: 1080, primary: true, dpi: 96 },
    { id: 2, left: -1920, top: 0, width: 1920, height: 1080, primary: false, dpi: 144 },
  ]
  monitorFailure: Error | undefined
  looks: unknown[] = []
  // Each look gives the next of these, then 'same'. A name is the hash of a frame with that many bytes.
  frames: (number | Error | 'same')[] = []
  desktop = {
    capture: async (monitor?: number) => {
      this.shots += 1
      this.shotMonitors.push(monitor)
      if (this.shotFailure) throw this.shotFailure
      const jpeg = Buffer.alloc(this.shotBytes, 7)
      jpeg.set([0xff, 0xd8, 0xff], 0)
      return { jpeg, ...this.shotValue, ...(this.shotArea ? { area: this.shotArea } : {}) }
    },
    monitors: async () => {
      if (this.monitorFailure) throw this.monitorFailure
      return this.monitorList
    },
    watch: async (look: unknown) => {
      this.looks.push(look)
      const next = this.frames.shift() ?? 'same'
      if (next instanceof Error) throw next
      if (next === 'same') return { same: true as const, hash: 'same' }
      const jpeg = Buffer.alloc(next, 7)
      jpeg.set([0xff, 0xd8, 0xff], 0)
      return { jpeg, hash: `h${next}`, ...this.shotValue, width: 800, height: 450 }
    },
    act: async (action: { t: string }, geometry: unknown) => {
      const pointer = ['input.mouse', 'input.drag', 'input.scroll'].includes(action.t)
      if (pointer && !geometry) throw new DesktopError('no_screen')
      if (this.actionFailure) throw this.actionFailure
      this.actions.push(action)
      this.actionGeometry.push(geometry)
    },
    click: async (click: { t: string }, geometry: unknown) => {
      if (!geometry) throw new DesktopError('no_screen')
      if (this.actionFailure) throw this.actionFailure
      this.actions.push(click)
      this.actionGeometry.push(geometry)
    },
  }
  // The Windows helper: what it looks at again, and the unlocks it was asked for.
  refreshes = 0
  refreshAdds: string[] | undefined
  unlocks = 0
  unlockFailure: Error | undefined
  refresh = async () => {
    this.refreshes += 1
    if (this.refreshAdds) {
      this.features = [...this.features.filter((name) => name !== 'unlock'), ...this.refreshAdds]
    }
  }
  unlock = async () => {
    this.unlocks += 1
    if (this.unlockFailure) throw this.unlockFailure
  }
  // What the helper says about the lock; an Error makes the question fail.
  lockState: boolean | undefined | Error = true
  locked = async () => {
    if (this.lockState instanceof Error) throw this.lockState
    return this.lockState
  }
  places: string[] = []
  paths = {
    open: async (path: string) => {
      if (this.actionFailure) throw this.actionFailure
      this.places.push(path)
    },
    place: async (place: string) => {
      if (this.actionFailure) throw this.actionFailure
      this.places.push(`place:${place}`)
    },
  }

  constructor(features: readonly string[]) {
    this.features = features
  }
}

export type Rig = Awaited<ReturnType<typeof makeRig>>

export async function makeRig(
  options: {
    maxConnections?: number
    wrapInbox?: (inbox: Inbox) => Inbox
    wrapVerifier?: (verifier: Verifier) => Verifier
    wrapOpenSource?: (open: typeof openSource) => typeof openSource
    system?: SystemInfo
    features?: readonly string[]
    // Keeps an activity log and an owner file in the rig's folder.
    activity?: boolean
    // Leaves the owner to the agent's memory, as a laptop without an owner file would.
    memoryOwner?: boolean
    // WebRTC for the direct path; without it the laptop does not list the feature.
    direct?: SessionCtx['direct']
    // Gives the laptop a push key and a fake push service, so that notifications and approvals are listed.
    push?: boolean
    // Refuse a loopback push address, as a build without the test flag does.
    pushStrict?: boolean
    // Default approval rules the laptop starts with, and the way it finds real paths.
    rules?: string[]
    fs?: Fs
  } = {},
) {
  const dir = await scratchDir()
  const lines: string[] = []
  const log = makeLogger((line) => lines.push(line))
  const downloads = await scratchDir()
  const timers = new FakeTimers()
  const identity = await generateIdentity()
  const devices = await openDevices(dir)
  const activity: Activity | undefined = options.activity
    ? await openActivity(join(dir, 'activity.jsonl'), { now: timers.now, log })
    : undefined
  const owner = await openOwner(dir)
  const terminals = new FakeTerminals()
  const clipboard = new FakeClipboard()
  const power = new FakePower()
  const laptop = new FakeLaptop(options.features ?? [])
  const inbox = (options.wrapInbox ?? ((plain: Inbox) => plain))(
    createInbox({ downloads: async () => downloads, timers, log }),
  )
  const pushed: PushRequest[] = []
  const push = { status: 201 }
  const pushStore = memoryPushStore()
  const approveRules = memoryRuleStore(options.rules)
  const approveHistory = memoryHistoryStore()
  const vapid = {
    publicKey: toBase64Url(new Uint8Array(65).fill(4)),
    privateKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey,
  }
  const published: { conn: string; message: ToConn }[] = []
  const listeners: (() => void)[] = []
  let failPublish = false
  const agent: Agent = createAgent({
    identity,
    config: { origin: ORIGIN, relaySecret: SECRET },
    rpId: RP_ID,
    host: 'laptop',
    devices,
    ...(options.memoryOwner ? {} : { owner }),
    ...(activity ? { activity } : {}),
    ...(options.push
      ? {
          webpush: {
            vapid,
            store: pushStore,
            allowLocal: !options.pushStrict,
            post: async (request: PushRequest) => {
              pushed.push(request)
              return push.status
            },
          },
        }
      : {}),
    ...(options.rules
      ? {
          approve: {
            rules: approveRules,
            history: approveHistory,
            fs: options.fs ?? { home: '/home/me', realpath: (path) => path },
          },
        }
      : {}),
    terminals,
    clipboard,
    power,
    inbox,
    openSource: (options.wrapOpenSource ?? ((plain: typeof openSource) => plain))(openSource),
    verifier: (options.wrapVerifier ?? ((plain: Verifier) => plain))(webauthn),
    timers,
    log,
    publish: async (conn, message) => {
      if (failPublish) throw new Error('redis down')
      published.push({ conn: toHex(conn), message })
      for (const wake of listeners.splice(0)) wake()
    },
    newId: () => toBase64Url(randomBytes(16)),
    maxConnections: options.maxConnections ?? 16,
    ...(options.system ? { system: options.system } : {}),
    ...(options.direct ? { direct: options.direct } : {}),
    ...(options.features ? { laptop } : {}),
  })

  async function nextPublished(conn: string, after: number): Promise<ToConn> {
    for (let turn = 0; turn < 400; turn++) {
      const seen = published.filter((entry) => entry.conn === conn)
      const next = seen[after]
      if (next) return next.message
      await new Promise<void>((resolve) => {
        listeners.push(resolve)
        setTimeout(resolve, 5)
      })
    }
    throw new Error('nothing was published')
  }

  const core: RigCore = {
    agent,
    agentKey: identity.publicKey,
    nextPublished,
    os: options.system?.os ?? 'wsl',
    hasFeatures: options.features !== undefined,
  }

  return {
    dir,
    downloads,
    identity,
    devices,
    timers,
    terminals,
    clipboard,
    power,
    laptop,
    lines,
    inbox,
    agent,
    activity,
    owner,
    published,
    pushed,
    push,
    pushStore,
    approveRules,
    approveHistory,
    vapid,
    nextPublished,
    failPublish(value: boolean) {
      failPublish = value
    },
    async addDevice(name = 'My Pixel', counter = 0, addedAt = timers.now()): Promise<Phone> {
      const phoneIdentity = await generateIdentity()
      const passkey = await makePasskey(ORIGIN, RP_ID)
      const id = toBase64Url(randomBytes(12))
      const device: Device = {
        id,
        name,
        deviceKey: toBase64Url(phoneIdentity.publicKey),
        credentialId: passkey.credentialId,
        credentialPublicKey: toBase64Url(passkey.cosePublicKey),
        counter,
        addedAt,
      }
      await devices.add(device)
      return new Phone(core, device, phoneIdentity, passkey)
    },
  }
}

export type RigCore = {
  agent: Agent
  agentKey: Uint8Array
  os: SystemInfo['os']
  hasFeatures: boolean
  nextPublished(conn: string, after: number): Promise<ToConn>
}

export class Phone {
  rig: RigCore
  device: Device
  identity: Identity
  passkey: Passkey
  conn: Uint8Array
  key: string
  channel: Channel | undefined
  transcript: Uint8Array | undefined
  seen = 0

  constructor(rig: RigCore, device: Device, identity: Identity, passkey: Passkey) {
    this.rig = rig
    this.device = device
    this.identity = identity
    this.passkey = passkey
    this.conn = randomBytes(16)
    this.key = toHex(this.conn)
  }

  /** A second connection of the same device, with its own connection id. */
  another(): Phone {
    return new Phone(this.rig, this.device, this.identity, this.passkey)
  }

  open(sub = `device:${this.device.id}`): void {
    this.rig.agent.onBus({ event: 'open', conn: this.conn, sub })
  }

  sendRaw(data: Uint8Array): void {
    this.rig.agent.onBus({ event: 'data', conn: this.conn, data })
  }

  sendControl(value: object): void {
    this.sendRaw(encodeControlFrame(value))
  }

  async sendMessage(message: PhoneMessage | FileChunk): Promise<void> {
    if (!this.channel) throw new Error('no channel')
    this.sendRaw(await this.channel.seal(encodeMessage(message)))
  }

  close(): void {
    this.rig.agent.onBus({ event: 'close', conn: this.conn })
  }

  async nextRaw(): Promise<ToConn> {
    const message = await this.rig.nextPublished(this.key, this.seen)
    this.seen += 1
    return message
  }

  // The features hint follows every unlocked state. A rig without features skips it here, so the tests of other things
  // need not expect it; `nextAny` returns it.
  hints = 0

  async nextAny(): Promise<AgentMessage | FileChunk> {
    const raw = await this.nextRaw()
    if (raw.event !== 'data' || !this.channel) throw new Error(`unexpected ${raw.event}`)
    return decodeMessage(await this.channel.open(raw.data), 'agent')
  }

  async next(): Promise<AgentMessage | FileChunk> {
    for (;;) {
      const message = await this.nextAny()
      if (!this.rig.hasFeatures && message.t === 'ok' && message.re === FEATURES_HINT.re)
        this.hints += 1
      else return message
    }
  }

  async nextOfKind<T extends AgentMessage['t']>(t: T): Promise<Extract<AgentMessage, { t: T }>> {
    for (let turn = 0; turn < 50; turn++) {
      const message = await this.next()
      if (message.t === t) return message as Extract<AgentMessage, { t: T }>
    }
    throw new Error(`no ${t} message`)
  }

  async handshake(): Promise<AgentMessage | FileChunk> {
    this.open()
    const phone = await startPhone(this.identity, this.rig.agentKey, this.device.id)
    this.sendControl(phone.hello)
    const welcome = await this.nextRaw()
    if (welcome.event !== 'data') throw new Error('no welcome')
    const frame = decodeFrame(welcome.data)
    if (frame.kind !== 0) throw new Error('welcome is not a control frame')
    const done = await phone.finish(frame.value)
    this.sendControl(done.message)
    this.channel = done.channel
    this.transcript = done.transcript
    return this.next()
  }

  async unlock(
    options: CeremonyOptions & { challenge?: string } = {},
  ): Promise<AgentMessage | FileChunk> {
    if (!this.transcript) throw new Error('no transcript')
    const challenge = options.challenge ?? toBase64Url(await unlockChallenge(this.transcript))
    await this.sendMessage({
      t: 'unlock',
      assertion: await this.passkey.assert(challenge, options),
    })
    return this.next()
  }

  async ready(): Promise<void> {
    await this.handshake()
    const state = await this.unlock({ counter: 1 })
    if (state.t !== 'state' || !state.unlocked) throw new Error('not unlocked')
    // On WSL the features hint is the only message after the state. Elsewhere the system hint comes first.
    if (!this.rig.hasFeatures && this.rig.os === 'wsl' && (await this.nextAny()).t !== 'ok')
      throw new Error('no hint')
  }
}

export type { DeviceStore, ToAgent }
