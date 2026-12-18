import { type AgentMessage, type PathName, SCREEN_PART, toBase64Url } from '@copy-pasta/protocol'
import { type Desktop, DesktopError, type Frame, type Geometry } from './desktop.ts'
import type { Timers } from './timers.ts'

// The live view of the screen, for one phone: a frame only when the screen changed, paced by how fast the link is,
// smaller and rougher when the phone falls behind. See docs/protocol.md, "Monitors and live view".

export type LinkSpeed = 'fast' | 'slow'

// How fast the link to the phone is. The relay is slow; the direct link and TURN are fast.
// This is the one place that decides it, and everything below follows it.
export function linkSpeed(path: PathName): LinkSpeed {
  return path === 'relay' ? 'slow' : 'fast'
}

// The shortest time between two looks at the screen, and how many frames may wait for the phone.
export const PACE: Record<LinkSpeed, { everyMs: number; inFlight: number }> = {
  fast: { everyMs: 100, inFlight: 2 },
  slow: { everyMs: 400, inFlight: 1 },
}
// From the best picture to the roughest one.
type Level = { quality: number; maxWidth: number }
export const LEVELS: readonly Level[] = [
  { quality: 70, maxWidth: 1600 },
  { quality: 55, maxWidth: 1280 },
  { quality: 40, maxWidth: 960 },
  { quality: 40, maxWidth: 640 },
]
// A frame the phone took longer than SLOW_MS to show counts as the phone falling behind; one shown within
// FAST_MS counts as good, and GOOD_FRAMES good ones in a row bring a better picture back.
export const SLOW_MS = 1200
export const FAST_MS = 400
export const GOOD_FRAMES = 5
// No acknowledgement for this long ends the live view.
export const IDLE_MS = 2 * 60_000

type Session = {
  monitor: number | undefined
  startedAt: number
  lastAck: number
  lastLook: number
  frame: number
  level: number
  good: number
  hash: string | undefined
  waiting: boolean
  cancel: (() => void) | undefined
  // The frames the phone has not shown yet, with when they went and what their picture is.
  sent: Map<number, { at: number; geometry: Geometry }>
}

export type Live = {
  // Starts the live view of a monitor (undefined for all), or moves a running one to another monitor.
  start(monitor: number | undefined): void
  // The phone shows a frame.
  ack(frame: number): void
  // The phone asked to stop, locked or went away: ends it without a word to the phone.
  stop(): void
}

export type LiveDeps = {
  desktop(): Desktop | undefined
  timers: Timers
  speed(): LinkSpeed
  allowed(): boolean
  post(message: AgentMessage): Promise<void>
  // The picture the phone shows now, which is what its taps are placed on.
  adopt(geometry: Geometry): void
  // Called once when a live view ends, with how long it ran in seconds. Never what it showed.
  ended(seconds: number): void
}

export function createLive({
  desktop,
  timers,
  speed,
  allowed,
  post,
  adopt,
  ended,
}: LiveDeps): Live {
  let session: Session | undefined

  function end(s: Session, reason: string | undefined): void {
    if (session !== s) return
    session = undefined
    s.cancel?.()
    ended(Math.max(1, Math.round((timers.now() - s.startedAt) / 1000)))
    if (reason) void post({ t: 'live.end', reason })
  }

  function later(s: Session, ms: number): void {
    s.cancel?.()
    s.cancel = timers.after(ms, () => void look(s))
  }

  function resume(s: Session): void {
    later(s, Math.max(0, s.lastLook + PACE[speed()].everyMs - timers.now()))
  }

  // Nothing to do until the phone shows a frame, but the phone may never do it: look again when the time is up.
  function wait(s: Session): void {
    s.waiting = true
    later(s, Math.max(1, IDLE_MS - (timers.now() - s.lastAck) + 1))
  }

  async function send(s: Session, frame: Extract<Frame, { jpeg: Buffer }>): Promise<void> {
    const { jpeg, hash: _hash, ...geometry } = frame
    s.frame += 1
    const number = s.frame
    const parts = Math.ceil(jpeg.length / SCREEN_PART)
    for (let index = 0; index < parts; index += 1) {
      const data = toBase64Url(jpeg.subarray(index * SCREEN_PART, (index + 1) * SCREEN_PART))
      await post({ t: 'live.part', frame: number, index, data })
      if (session !== s) return
    }
    s.sent.set(number, { at: timers.now(), geometry })
    await post({
      t: 'live.image',
      frame: number,
      parts,
      bytes: jpeg.length,
      width: geometry.width,
      height: geometry.height,
    })
  }

  async function look(s: Session): Promise<void> {
    s.cancel = undefined
    s.waiting = false
    if (!allowed()) return end(s, undefined)
    if (timers.now() - s.lastAck > IDLE_MS) return end(s, 'idle')
    const current = desktop()
    if (!current?.watch) return end(s, 'unsupported')
    s.lastLook = timers.now()
    let frame: Frame
    try {
      frame = await current.watch({
        monitor: s.monitor,
        since: s.hash,
        ...(LEVELS[s.level] as Level),
      })
    } catch (error) {
      return end(s, error instanceof DesktopError ? error.code : 'failed')
    }
    if (session !== s) return
    if (!allowed()) return end(s, undefined)
    s.hash = frame.hash
    if ('jpeg' in frame) {
      await send(s, frame)
      if (session !== s) return
    }
    if (s.sent.size >= PACE[speed()].inFlight) wait(s)
    else resume(s)
  }

  return {
    start(monitor) {
      const now = timers.now()
      const previous = session
      previous?.cancel?.()
      const s: Session = {
        monitor,
        startedAt: previous?.startedAt ?? now,
        lastAck: now,
        lastLook: 0,
        frame: previous?.frame ?? 0,
        level: previous?.level ?? 0,
        good: 0,
        hash: undefined,
        waiting: false,
        cancel: undefined,
        sent: new Map(),
      }
      session = s
      later(s, 0)
    },
    ack(frame) {
      const s = session
      const sent = s?.sent.get(frame)
      if (!s || !sent) return
      s.sent.delete(frame)
      const now = timers.now()
      s.lastAck = now
      adopt(sent.geometry)
      const took = now - sent.at
      if (took > SLOW_MS) {
        s.level = Math.min(LEVELS.length - 1, s.level + 1)
        s.good = 0
      } else if (took <= FAST_MS) {
        s.good += 1
        if (s.good >= GOOD_FRAMES) {
          s.level = Math.max(0, s.level - 1)
          s.good = 0
        }
      } else s.good = 0
      if (s.waiting) resume(s)
    },
    stop() {
      if (session) end(session, undefined)
    },
  }
}
