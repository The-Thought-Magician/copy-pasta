export const FLICK_MS = 250
export const FLICK_PX = 30
// A longer stroke is a deliberate scroll, however fast.
export const FLICK_MAX_PX = 80

export const MIN_FONT = 10
export const MAX_FONT = 22
export const DEFAULT_FONT = 14

// A row is about this tall at the default font.
const ROW_PX = 17

export type Point = { x: number; y: number; t: number }
export type Direction = 'up' | 'down' | 'left' | 'right'

export const ARROWS: Record<Direction, string> = {
  up: '\u001b[A',
  down: '\u001b[B',
  right: '\u001b[C',
  left: '\u001b[D',
}

// A quick, short stroke (30 to 80 px) is a flick in the direction the finger went; anything slower or longer is a drag.
export function flick(from: Point, to: Point): Direction | undefined {
  if (to.t - from.t >= FLICK_MS) return undefined
  const dx = to.x - from.x
  const dy = to.y - from.y
  const reach = Math.max(Math.abs(dx), Math.abs(dy))
  if (reach <= FLICK_PX || reach > FLICK_MAX_PX) return undefined
  if (Math.abs(dy) >= Math.abs(dx)) return dy < 0 ? 'up' : 'down'
  return dx < 0 ? 'left' : 'right'
}

// Until a finger has been down this long, or gone this far, it may still turn out to be a flick, so it does not scroll yet.
export const mayScroll = (from: Point, to: Point): boolean =>
  to.t - from.t >= FLICK_MS ||
  Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y)) > FLICK_MAX_PX

export const clampFont = (size: number): number =>
  Math.min(MAX_FONT, Math.max(MIN_FONT, Math.round(size)))

export const spread = (a: { clientX: number; clientY: number }, b: typeof a): number =>
  Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)

// The font size after two fingers moved from startSpread apart to spread apart.
export function pinchFont(start: number, startSpread: number, now: number): number {
  return clampFont(startSpread > 0 ? (start * now) / startSpread : start)
}

export const rowHeight = (size: number): number => Math.round((ROW_PX * size) / DEFAULT_FONT)
