import { DesktopError, type Geometry } from './desktop.ts'
import type { Run } from './run.ts'

// What the Linux and macOS screen and input backends share. See docs/design.md, "Linux and macOS desktop".
export const MAX_WIDTH = 1600
export const QUALITIES = [70, 55, 40] as const
export const TOOL_MS = 30_000

export function onPath(name: string, env: NodeJS.ProcessEnv, exists: (path: string) => boolean) {
  return (env.PATH ?? '').split(':').some((dir) => dir !== '' && exists(`${dir}/${name}`))
}

// The picture is at most MAX_WIDTH wide and keeps the shape of the desktop.
export function pictureSize(width: number, height: number): { width: number; height: number } {
  const wide = Math.min(MAX_WIDTH, width)
  return { width: wide, height: Math.max(1, Math.round((height * wide) / width)) }
}

// The desktop pixel under the middle of a picture pixel. The picture shows the whole desktop.
export function pointOf(
  x: number,
  y: number,
  geometry: Geometry | undefined,
): [x: number, y: number] {
  if (!geometry) throw new DesktopError('no_screen')
  if (x >= geometry.width || y >= geometry.height) throw new DesktopError('out_of_range')
  return [
    geometry.left + Math.floor(((x + 0.5) * geometry.desktopWidth) / geometry.width),
    geometry.top + Math.floor(((y + 0.5) * geometry.desktopHeight) / geometry.height),
  ]
}

// The pointer positions of a drag, ending at the target.
export function dragSteps(
  from: [number, number],
  to: [number, number],
  count: number,
): [number, number][] {
  return Array.from({ length: count }, (_, n) => {
    const share = (n + 1) / count
    return [
      Math.round(from[0] + (to[0] - from[0]) * share),
      Math.round(from[1] + (to[1] - from[1]) * share),
    ]
  })
}

// The size stored in a JPEG header, or undefined when the bytes are not a JPEG with one.
export function jpegSize(jpeg: Buffer): { width: number; height: number } | undefined {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return undefined
  let at = 2
  while (at + 9 < jpeg.length) {
    if (jpeg[at] !== 0xff) return undefined
    const marker = jpeg[at + 1] as number
    const frame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)
    if (frame) return { height: jpeg.readUInt16BE(at + 5), width: jpeg.readUInt16BE(at + 7) }
    at += 2 + jpeg.readUInt16BE(at + 2)
  }
  return undefined
}

// One job at a time: two would fight over the pointer and the keyboard.
export function serial(): <T>(job: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()
  return (job) => {
    const next = tail.then(job, job)
    tail = next.catch(() => undefined)
    return next
  }
}

// logind says whether the user's own graphical session is locked. Anything it cannot tell counts as not locked.
export async function linuxLocked(run: Run, uid: number, env: NodeJS.ProcessEnv): Promise<boolean> {
  const opts = { env, timeoutMs: 10_000 }
  try {
    const user = await run(
      'loginctl',
      ['show-user', String(uid), '--property=Display', '--value'],
      opts,
    )
    const session = user.stdout.trim()
    if (user.code !== 0 || !/^[A-Za-z0-9]+$/.test(session)) return false
    const hint = await run(
      'loginctl',
      ['show-session', session, '--property=LockedHint', '--value'],
      opts,
    )
    return hint.code === 0 && hint.stdout.trim() === 'yes'
  } catch {
    return false
  }
}
