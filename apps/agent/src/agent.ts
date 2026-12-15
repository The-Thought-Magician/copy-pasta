import { type Identity, type ToAgent, type ToConn, toHex } from '@copy-pasta/protocol'
import type { Clipboard } from './clipboard.ts'
import type { Inbox } from './inbox.ts'
import type { Logger } from './log.ts'
import type { openSource } from './outbox.ts'
import { createPairing, type PairIo, type PairJob } from './pairing.ts'
import type { Power } from './power.ts'
import { createSession, fitsMessage, type Live, type Session, type SessionCtx } from './session.ts'
import type { DeviceStore } from './store.ts'
import type { Terminals } from './terminals.ts'
import type { Timers } from './timers.ts'
import type { SendJob } from './transfers.ts'
import type { Verifier } from './webauthn.ts'
import { createWindows } from './window.ts'

const REMEMBERED_CLOSES = 1024

export type AgentDeps = {
  identity: Identity
  config: { origin: string; relaySecret: string }
  rpId: string
  host: string
  devices: DeviceStore
  terminals: Terminals
  clipboard: Clipboard
  power: Power
  inbox: Inbox
  openSource: typeof openSource
  verifier: Verifier
  timers: Timers
  log: Logger
  publish(conn: Uint8Array, message: ToConn): Promise<void>
  newId(): string
  maxConnections: number
}

export type DeviceInfo = {
  id: string
  name: string
  addedAt: number
  connected: boolean
  unlocked: boolean
}

export type Agent = {
  onBus(message: ToAgent): void
  onDrop(): void
  terminalsChanged(): void
  revoke(id: string): Promise<boolean>
  devices(): DeviceInfo[]
  status(): { sessions: number; unlocked: number; terminals: number }
  pair(io: PairIo): Promise<PairJob>
  sendText(text: string, secret: boolean): Promise<string>
  sendFile(path: string): Promise<SendJob & { device: string }>
  stop(): void
}

export function createAgent(deps: AgentDeps): Agent {
  const { devices, terminals, timers, log, publish, maxConnections } = deps
  const sessions = new Map<string, Session>()
  const live = new Map<string, Live>()
  const byDevice = new Map<string, Live>()
  const closedBefore = new Set<string>()

  const windows = createWindows({ timers, onEnd: (id) => byDevice.get(id)?.windowEnded() })
  const pairing = createPairing({
    identity: deps.identity,
    config: deps.config,
    rpId: deps.rpId,
    devices,
    verifier: deps.verifier,
    timers,
    log,
    newId: deps.newId,
  })

  const ctx: SessionCtx = {
    ...deps,
    windows,
    pairing,
    ready(session) {
      const older = byDevice.get(session.device.id)
      live.set(session.key, session)
      byDevice.set(session.device.id, session)
      older?.end('replaced')
    },
    ended(key) {
      sessions.delete(key)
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

  function open(conn: Uint8Array, sub: string): void {
    const key = toHex(conn)
    const existing = sessions.get(key)
    if (existing) {
      existing.end('duplicate open')
      return
    }
    const id = sub.slice(sub.indexOf(':') + 1)
    const device = devices.get(id)
    if (sessions.size >= maxConnections) {
      close(conn, key, 'too many connections')
    } else if (sub.startsWith('device:') && device) {
      sessions.set(key, createSession(ctx, conn, { kind: 'device', device }))
    } else if (sub.startsWith('pair:') && pairing.accepts(id)) {
      sessions.set(key, createSession(ctx, conn, { kind: 'pair', id }))
    } else {
      close(conn, key, 'unknown device or pairing')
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
    },
    terminalsChanged() {
      for (const session of byDevice.values()) session.announce()
    },
    async revoke(id) {
      const removed = await devices.remove(id)
      byDevice.get(id)?.end('revoked')
      windows.lock(id)
      return removed
    },
    devices: () =>
      devices.list().map((device) => ({
        id: device.id,
        name: device.name,
        addedAt: device.addedAt,
        connected: byDevice.has(device.id),
        unlocked: windows.isOpen(device.id),
      })),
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
