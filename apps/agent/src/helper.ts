import { z } from 'zod'
import {
  checkShot,
  DesktopError,
  framed,
  plan,
  planClick,
  type Shot,
  type WindowsDesktop,
} from './desktop.ts'
import type { Run } from './run.ts'

// The Windows helper service (apps/agent/helper). The agent reaches it through the client mode of its exe,
// which is run from WSL: one JSON request on stdin, one JSON reply on stdout. See docs/protocol.md, "Windows helper".
export const HELPER_EXE = '/mnt/c/Program Files/copy-pasta/copypasta-helper.exe'

const CALL_MS = 25_000
const STATUS_MS = 6_000
const UNLOCK_MS = 14_000
const MAX_REPLY = 1_500_000

const failed = z.object({ ok: z.literal(false), code: z.string() })
const statusReply = z.union([
  z.object({ ok: z.literal(true), pin: z.boolean(), locked: z.boolean().optional() }),
  failed,
])
const inputReply = z.union([z.object({ ok: z.literal(true) }), failed])
const unlockReply = z.union([z.object({ ok: z.literal(true), unlocked: z.boolean() }), failed])
const dimension = z.number().int().min(-100_000).max(100_000)
const captureReply = z.union([
  z.object({
    ok: z.literal(true),
    desktop: z.string(),
    left: dimension,
    top: dimension,
    desktopWidth: dimension,
    desktopHeight: dimension,
    width: dimension,
    height: dimension,
    jpeg: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/),
  }),
  failed,
])

// What the helper says about the desktop, in the words of the agent's own errors.
const CODES: Record<string, ConstructorParameters<typeof DesktopError>[0]> = {
  no_desktop: 'no_desktop',
  blocked: 'input_blocked',
  uac_prompt: 'uac_prompt',
  no_pin: 'no_pin',
}

export type Helper = {
  // Each answers undefined when the helper is not installed or not running, so the caller can fall back.
  // `locked` is absent from a helper that predates it.
  status(): Promise<{ pin: boolean; locked?: boolean | undefined } | undefined>
  capture(): Promise<Shot | undefined>
  input(ops: readonly number[]): Promise<boolean>
  unlock(): Promise<boolean | undefined>
}

export function createHelper(run: Run): Helper {
  async function call<T extends object>(
    request: unknown,
    schema: z.ZodType<T>,
    timeoutMs: number,
  ): Promise<T | undefined> {
    let stdout: string
    try {
      const result = await run(HELPER_EXE, ['client'], {
        input: JSON.stringify(request),
        cwd: '/mnt/c',
        timeoutMs,
        maxOutput: MAX_REPLY,
      })
      if (result.code !== 0) return undefined
      stdout = result.stdout
    } catch {
      return undefined
    }
    let reply: T
    try {
      reply = schema.parse(JSON.parse(stdout.trim()))
    } catch {
      throw new DesktopError('failed')
    }
    const gone = 'code' in reply && (reply.code === 'unavailable' || reply.code === 'no_session')
    return gone ? undefined : reply
  }

  function refuse(code: string): never {
    throw new DesktopError(CODES[code] ?? 'failed')
  }

  return {
    async status() {
      const reply = await call({ op: 'status' }, statusReply, STATUS_MS).catch(() => undefined)
      return reply?.ok ? { pin: reply.pin, locked: reply.locked } : undefined
    },
    async capture() {
      const reply = await call({ op: 'capture' }, captureReply, CALL_MS)
      if (!reply) return undefined
      if (!reply.ok) return refuse(reply.code)
      const { width, height, left, top, desktopWidth, desktopHeight } = reply
      const geometry = { width, height, left, top, desktopWidth, desktopHeight }
      return checkShot(geometry, Buffer.from(reply.jpeg, 'base64'))
    },
    async input(ops) {
      const reply = await call({ op: 'input', ops }, inputReply, CALL_MS)
      if (!reply) return false
      if (!reply.ok) refuse(reply.code)
      return true
    },
    async unlock() {
      const reply = await call({ op: 'unlock' }, unlockReply, UNLOCK_MS)
      if (!reply) return undefined
      if (!reply.ok) return refuse(reply.code)
      return reply.unlocked
    },
  }
}

// The picture is not there for a phone that cannot see the desktop: the lock screen, or a secure desktop.
const unseen = (error: unknown): boolean =>
  error instanceof DesktopError && (error.code === 'desktop_locked' || error.code === 'no_desktop')

// With the helper, the screen and the input go through it, so they reach the lock screen, UAC prompts and
// elevated windows. Without it, or when its service is not running, the plain desktop is used.
// A single monitor, the monitor list and the live view come from the plain desktop first, which is the faster
// one; they turn to the helper's whole-desktop picture only when the plain desktop sees nothing.
export function createHelperDesktop(helper: Helper, fallback: WindowsDesktop): WindowsDesktop {
  const { monitors, watch } = fallback
  // Linux windows ignore the Unicode key events that the helper types text with, so their text takes the
  // plain desktop. Anything but a clear yes, an error included, leaves the helper in charge.
  async function linuxFront(): Promise<boolean> {
    try {
      return (await fallback.front?.()) === true
    } catch {
      return false
    }
  }
  return {
    async capture(monitor) {
      if (monitor === undefined) return (await helper.capture()) ?? fallback.capture()
      try {
        return await fallback.capture(monitor)
      } catch (error) {
        const shot = unseen(error) ? await helper.capture() : undefined
        if (!shot) throw error
        return shot
      }
    },
    async act(action, geometry) {
      const ops = plan(action, geometry)
      // Returned from here on either way: the same text is never played twice.
      if (action.t === 'input.text' && (await linuxFront())) return fallback.act(action, geometry)
      if (!(await helper.input(ops))) await fallback.act(action, geometry)
    },
    async click(click, geometry) {
      const ops = planClick(click, geometry)
      if (!(await helper.input(ops))) await fallback.click(click, geometry)
    },
    ...(monitors ? { monitors: () => monitors.call(fallback) } : {}),
    ...(watch
      ? {
          async watch(look) {
            try {
              return await watch.call(fallback, look)
            } catch (error) {
              const shot = unseen(error) ? await helper.capture() : undefined
              if (!shot) throw error
              return framed(shot, look.since)
            }
          },
        }
      : {}),
  }
}

export type HelperState = {
  refresh(): Promise<void>
  features(): string[]
  unlock(): Promise<void>
  // Whether the screen is locked. undefined when the helper cannot say. Looked up at most once in LOCKED_MS.
  locked(): Promise<boolean | undefined>
}

const LOCKED_MS = 2_000

// `unlock` is listed only while the helper answers and a PIN is stored, and `unlock.state` only when
// that helper also reports the lock. refresh() looks again.
export function createHelperState(helper: Helper, now: () => number = Date.now): HelperState {
  let ready = false
  let reports = false
  let seen: { at: number; locked: boolean | undefined } | undefined
  let asking: Promise<boolean | undefined> | undefined
  return {
    async refresh() {
      const status = await helper.status()
      ready = status?.pin === true
      reports = status?.locked !== undefined
      if (status) seen = { at: now(), locked: status.locked }
    },
    features: () => (ready ? ['unlock', ...(reports ? ['unlock.state'] : [])] : []),
    async unlock() {
      const unlocked = await helper.unlock()
      if (unlocked === undefined) throw new DesktopError('no_helper')
      if (!unlocked) throw new DesktopError('unlock_failed')
      seen = undefined
    },
    locked() {
      if (seen && now() - seen.at < LOCKED_MS) return Promise.resolve(seen.locked)
      asking ??= helper
        .status()
        .then((status) => {
          seen = status ? { at: now(), locked: status.locked } : undefined
          return status?.locked
        })
        .finally(() => {
          asking = undefined
        })
      return asking
    },
  }
}
