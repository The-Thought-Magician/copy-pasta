import { z } from 'zod'
import {
  checkShot,
  DesktopError,
  type Frame,
  framed,
  type Look,
  type Monitor,
  plan,
  planClick,
  type WindowsDesktop,
} from './desktop.ts'
import type { Worker } from './worker.ts'

// The screen and the input through the long-lived worker, which avoids starting PowerShell and compiling
// C# on every call. When the worker cannot be started here, the plain PowerShell desktop does the work.
const INPUT_MS = 30_000
const CAPTURE_MS = 15_000
const FRONT_MS = 5_000

const failed = z.object({ ok: z.literal(false), code: z.string() })
const size = z.number().int().min(-100_000).max(100_000)
const picture = {
  hash: z.string().max(32),
  left: size,
  top: size,
  desktopWidth: size,
  desktopHeight: size,
  areaLeft: size,
  areaTop: size,
  areaWidth: size,
  areaHeight: size,
  width: size,
  height: size,
}
const captureReply = z.union([
  z.object({ ok: z.literal(true), ...picture, jpeg: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/) }),
  z.object({ ok: z.literal(true), same: z.literal(true), hash: z.string().max(32) }),
  failed,
])
const monitorsReply = z.union([
  z.object({
    ok: z.literal(true),
    monitors: z
      .array(
        z.object({
          id: z.number().int().min(1).max(16),
          left: size,
          top: size,
          width: size,
          height: size,
          primary: z.boolean(),
          dpi: z.number().int().min(24).max(1000),
        }),
      )
      .min(1)
      .max(16),
  }),
  failed,
])
const frontReply = z.object({ ok: z.literal(true), linux: z.literal(true) })
const inputReply = z.union([z.object({ ok: z.literal(true) }), failed])

const CODES: Record<string, ConstructorParameters<typeof DesktopError>[0]> = {
  locked: 'desktop_locked',
  nodesktop: 'no_desktop',
  no_desktop: 'no_desktop',
  blocked: 'input_blocked',
  no_monitor: 'no_monitor',
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new DesktopError('failed')
  return result.data
}

function refuse(code: string): never {
  throw new DesktopError(CODES[code] ?? 'failed')
}

export function createFastDesktop(worker: Worker, fallback: WindowsDesktop): WindowsDesktop {
  const take = (monitor: number | undefined, extra: object): Promise<unknown> =>
    worker.call({ op: 'capture', monitor: monitor ?? 0, ...extra }, CAPTURE_MS)

  function shot(reply: Extract<z.infer<typeof captureReply>, { jpeg: string }>, monitor?: number) {
    const { left, top, desktopWidth, desktopHeight, width, height } = reply
    const geometry = { left, top, desktopWidth, desktopHeight, width, height }
    const { areaLeft: aLeft, areaTop: aTop, areaWidth, areaHeight } = reply
    const area = { left: aLeft, top: aTop, width: areaWidth, height: areaHeight }
    return checkShot(
      monitor === undefined ? geometry : { ...geometry, area },
      Buffer.from(reply.jpeg, 'base64'),
    )
  }

  return {
    // False also without a worker, on a locked desktop and on any answer that is not a clear yes.
    async front() {
      return frontReply.safeParse(await worker.call({ op: 'front' }, FRONT_MS)).success
    },
    async capture(monitor) {
      const raw = await take(monitor, {})
      if (raw === undefined) {
        if (monitor !== undefined) throw new DesktopError('failed')
        return fallback.capture()
      }
      const reply = parse(captureReply, raw)
      if (!reply.ok) return refuse(reply.code)
      if (!('jpeg' in reply)) throw new DesktopError('failed')
      return shot(reply, monitor)
    },
    async watch(look: Look): Promise<Frame> {
      const raw = await take(look.monitor, {
        since: look.since,
        quality: look.quality,
        maxWidth: look.maxWidth,
      })
      if (raw === undefined) {
        if (look.monitor !== undefined) throw new DesktopError('failed')
        return framed(await fallback.capture(), look.since)
      }
      const reply = parse(captureReply, raw)
      if (!reply.ok) return refuse(reply.code)
      if (!('jpeg' in reply)) return { same: true, hash: reply.hash }
      return { ...shot(reply, look.monitor), hash: reply.hash }
    },
    async monitors(): Promise<Monitor[]> {
      const raw = await worker.call({ op: 'monitors' }, CAPTURE_MS)
      if (raw === undefined) throw new DesktopError('failed')
      const reply = parse(monitorsReply, raw)
      if (!reply.ok) return refuse(reply.code)
      return reply.monitors
    },
    async act(action, geometry) {
      const raw = await worker.call({ op: 'input', ops: plan(action, geometry) }, INPUT_MS)
      if (raw === undefined) return fallback.act(action, geometry)
      const reply = parse(inputReply, raw)
      if (!reply.ok) refuse(reply.code)
    },
    async click(click, geometry) {
      const raw = await worker.call({ op: 'input', ops: planClick(click, geometry) }, INPUT_MS)
      if (raw === undefined) return fallback.click(click, geometry)
      const reply = parse(inputReply, raw)
      if (!reply.ok) refuse(reply.code)
    },
  }
}
