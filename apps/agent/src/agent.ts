import {
  ACTIONS,
  type Identity,
  type SystemInfo,
  type ToAgent,
  type ToConn,
  toHex,
} from '@copy-pasta/protocol'
import type { Activity, Entry } from './activity.ts'
import type { Clipboard } from './clipboard.ts'
import type { DeviceInfo, Roster } from './devicectl.ts'
import { fitsMessage } from './fits.ts'
import type { Inbox } from './inbox.ts'
import { errorCode, type Logger } from './log.ts'
import type { openSource } from './outbox.ts'
import { memoryOwner, type OwnerStore } from './owner.ts'
import { createPairing, type PairIo, type PairJob } from './pairing.ts'
import type { Power } from './power.ts'
import { createSession, type Live, type Session, type SessionCtx, type Target } from './session.ts'
import type { Device, DeviceStore } from './store.ts'
import { type Laptop, WSL_SYSTEM } from './system.ts'
import type { Terminals } from './terminals.ts'
import type { Timers } from './timers.ts'
import type { Held, SendJob } from './transfers.ts'
import type { Verifier } from './webauthn.ts'
import { createWindows } from './window.ts'

const REMEMBERED_CLOSES = 1024
const HOLD_MS = 10 * 60_000
const MAX_PER_SUBJECT = 4

export type AgentDeps = {
  identity: Identity
  config: { origin: string; relaySecret: string }
  rpId: string
  host: string
  devices: DeviceStore
  // The owner file and the activity log. Without them the owner is held in memory and no log is kept.
  owner?: OwnerStore
  activity?: Activity
  terminals: Terminals
  clipboard: Clipboard
  power: Power
  system?: SystemInfo
  laptop?: Laptop
  inbox: Inbox
  // WebRTC, for the direct path. Absent when it cannot be loaded.
  direct?: SessionCtx['direct']
  openSource: typeof openSource
  verifier: Verifier
  timers: Timers
  log: Logger
  publish(conn: Uint8Array, message: ToConn): Promise<void>
  newId(): string
  maxConnections: number
}

export type { DeviceInfo }

export type Agent = {
  onBus(message: ToAgent): void
  onDrop(): void
  terminalsChanged(): void
  revoke(id: string): Promise<boolean>
  devices(): DeviceInfo[]
  // Makes a paired device the owner. False for an unknown device.
  setOwner(id: string): Promise<boolean>
  activity(device?: string): Entry[]
  status(): { sessions: number; unlocked: number; terminals: number }
  pair(io: PairIo): Promise<PairJob>
  sendText(text: string, secret: boolean): Promise<string>
  sendFile(path: string): Promise<SendJob & { device: string }>
  stop(): void
}

export function createAgent(deps: AgentDeps): Agent {
  const { devices, terminals, timers, log, publish, maxConnections } = deps
  const sessions = new Map<string, Session>()
  const subjects = new Map<string, string>()
  const live = new Map<string, Live>()
  const byDevice = new Map<string, Live>()
  const closedBefore = new Set<string>()
  const waiting = new Map<string, { held: Held; cancelTimer: () => void }[]>()

  async function giveUp(deviceId: string, held: Held, reason: string): Promise<void> {
    const rest = (waiting.get(deviceId) ?? []).filter((entry) => {
      if (entry.held !== held) return true
      entry.cancelTimer()
      return false
    })
    if (rest.length > 0) waiting.set(deviceId, rest)
    else waiting.delete(deviceId)
    await held.fail(reason)
  }

  async function resume(session: Live): Promise<void> {
    const entries = waiting.get(session.device.id) ?? []
    waiting.delete(session.device.id)
    for (const { held, cancelTimer } of entries) {
      cancelTimer()
      try {
        if (!(await held.unchanged())) await held.fail('file changed')
        else if (!(await session.adopt(held))) ctx.keep(session.device.id, [held])
      } catch (error) {
        log('file.resume_failed', { code: errorCode(error) })
        await held.fail('error').catch(() => undefined)
      }
    }
  }

  function failAll(deviceId: string, reason: string): Promise<unknown> {
    const entries = waiting.get(deviceId) ?? []
    return Promise.all(entries.map((entry) => giveUp(deviceId, entry.held, reason)))
  }

  const ownerStore = deps.owner ?? memoryOwner()

  // The chosen device while it is paired, else the one paired first.
  function ownerId(): string | undefined {
    const all = devices.list()
    const chosen = ownerStore.get()
    if (all.some((device) => device.id === chosen)) return chosen
    return all.reduce<Device | undefined>(
      (first, device) => (first && first.addedAt <= device.addedAt ? first : device),
      undefined,
    )?.id
  }

  function audit(device: { id: string; name: string }, action: string, detail = ''): void {
    void deps.activity?.record(device, action, detail)
  }

  async function removeDevice(id: string, by: string): Promise<boolean> {
    const device = devices.get(id)
    const removed = await devices.remove(id)
    byDevice.get(id)?.end('revoked')
    windows.lock(id)
    await failAll(id, 'revoked')
    if (removed && device) audit(device, ACTIONS.removed, `by ${by}`)
    return removed
  }

  function disconnectDevice(id: string, by: string): boolean {
    const device = devices.get(id)
    if (!device) return false
    byDevice.get(id)?.end('disconnected by the owner')
    windows.lock(id)
    audit(device, ACTIONS.dropped, `by ${by}`)
    return true
  }

  function deviceList(): DeviceInfo[] {
    const owner = ownerId()
    return devices.list().map((device) => ({
      id: device.id,
      name: device.name,
      addedAt: device.addedAt,
      connected: byDevice.has(device.id),
      unlocked: windows.isOpen(device.id),
      owner: device.id === owner,
      lastSeen: byDevice.has(device.id)
        ? timers.now()
        : (deps.activity?.lastSeen(device.id) ?? null),
    }))
  }

  const roster: Roster = {
    list: deviceList,
    owner: ownerId,
    disconnect: disconnectDevice,
    remove: removeDevice,
  }

  const windows = createWindows({ timers, onEnd: (id) => byDevice.get(id)?.windowEnded() })
  const pairing = createPairing({
    identity: deps.identity,
    config: deps.config,
    rpId: deps.rpId,
    devices: {
      ...devices,
      async add(device) {
        await devices.add(device)
        audit(device, ACTIONS.paired)
      },
    },
    verifier: deps.verifier,
    timers,
    log,
    newId: deps.newId,
  })

  // Only the owner device may unlock the laptop from the Screen tab.
  const mayUnlock = (deviceId: string): boolean => ownerId() === deviceId

  const ctx: SessionCtx = {
    ...deps,
    mayUnlock,
    system: deps.system ?? WSL_SYSTEM,
    windows,
    pairing,
    roster,
    keep(deviceId, held) {
      for (const job of held) {
        if (!devices.get(deviceId)) {
          void job.fail('revoked')
          continue
        }
        const cancelTimer = timers.after(HOLD_MS, () => {
          void giveUp(deviceId, job, 'phone did not return')
        })
        job.cancel = () => giveUp(deviceId, job, 'cancelled')
        waiting.set(deviceId, [...(waiting.get(deviceId) ?? []), { held: job, cancelTimer }])
      }
    },
    unlocked(session) {
      void resume(session)
    },
    ready(session) {
      const older = byDevice.get(session.device.id)
      live.set(session.key, session)
      byDevice.set(session.device.id, session)
      older?.end('replaced')
    },
    ended(key) {
      sessions.delete(key)
      subjects.delete(key)
      const session = live.get(key)
      live.delete(key)
      if (session && byDevice.get(session.device.id) === session) byDevice.delete(session.device.id)
    },
  }

  function close(conn: Uint8Array, key: string, reason: string): void {
    log('conn.closed', { reason })
    closedBefore.add(key)
    if (closedBefore.size > REMEMBERED_CLOSES) {
      for (const oldest of closedBefore) {
        closedBefore.delete(oldest)
        break
      }
    }
    publish(conn, { event: 'close' }).catch(() => undefined)
  }

  function makeRoom(sub: string): boolean {
    const mine = [...sessions].filter(([key]) => subjects.get(key) === sub)
    if (mine.length < MAX_PER_SUBJECT) return true
    const oldest = mine.find(([, session]) => !session.finished())
    oldest?.[1].end('replaced by a newer connection')
    return oldest !== undefined
  }

  function open(conn: Uint8Array, sub: string): void {
    const key = toHex(conn)
    const existing = sessions.get(key)
    if (existing) {
      existing.end('duplicate open')
      return
    }
    const id = sub.slice(sub.indexOf(':') + 1)
    const device = devices.get(id)
    const target: Target | undefined =
      sub.startsWith('device:') && device
        ? { kind: 'device', device }
        : sub.startsWith('pair:') && pairing.accepts(id)
          ? { kind: 'pair', id }
          : undefined
    if (!target) {
      close(conn, key, 'unknown device or pairing')
    } else if (!makeRoom(sub)) {
      close(conn, key, 'too many connections for one phone')
    } else if (sessions.size >= maxConnections) {
      close(conn, key, 'too many connections')
    } else {
      sessions.set(key, createSession(ctx, conn, target))
      subjects.set(key, sub)
    }
  }

  function target(): Live | undefined {
    let best: Live | undefined
    for (const session of byDevice.values()) {
      if (session.isUnlocked() && (!best || session.unlockedAt() >= best.unlockedAt()))
        best = session
    }
    return best
  }

  function chosen(): Live {
    const session = target()
    if (!session) throw new Error('no phone is connected and unlocked')
    return session
  }

  return {
    onBus(message) {
      const key = toHex(message.conn)
      const session = sessions.get(key)
      if (message.event === 'open') {
        open(message.conn, message.sub)
      } else if (message.event === 'close') {
        session?.end('closed by relay', false)
      } else if (session) {
        session.push(message.data)
      } else if (!closedBefore.has(key)) {
        close(message.conn, key, 'unknown connection')
      }
    },
    onDrop() {
      for (const session of [...sessions.values()]) session.end('subscription lost')
    },
    stop() {
      for (const session of [...sessions.values()]) session.end('stopping')
      for (const id of [...waiting.keys()]) void failAll(id, 'stopping')
    },
    terminalsChanged() {
      for (const session of byDevice.values()) session.announce()
    },
    revoke: (id) => removeDevice(id, 'the laptop'),
    devices: deviceList,
    async setOwner(id) {
      if (!devices.get(id)) return false
      await ownerStore.set(id)
      return true
    },
    activity: (device) => deps.activity?.list(device, 1000).reverse() ?? [],
    status: () => ({
      sessions: sessions.size,
      unlocked: [...byDevice.values()].filter((session) => session.isUnlocked()).length,
      terminals: terminals.list().length,
    }),
    pair: (io) => pairing.begin(io),
    async sendText(text, secret) {
      const session = chosen()
      if (!fitsMessage(text)) throw new Error('text is too large to send')
      await session.sendText(text, secret)
      return session.device.name
    },
    async sendFile(path) {
      const session = chosen()
      return { ...(await session.sendFile(path)), device: session.device.name }
    },
  }
}
