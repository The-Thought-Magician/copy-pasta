// The arithmetic behind the Screen tab: where the pointer is, how the picture is zoomed and panned,
// and how a place on the phone becomes a place in the laptop's picture.

export type Size = { width: number; height: number }
// Where the pointer is, as a share of the picture (0 to 1), so a new picture of another size keeps it in place.
export type Pointer = { fx: number; fy: number }
// The picture is drawn `scale` times as big as it fits, moved by x and y from the middle of the area.
export type View = { scale: number; x: number; y: number }

export const MIN_SCALE = 1
export const MAX_SCALE = 5
export const HOME: View = { scale: 1, x: 0, y: 0 }
export const CENTRE: Pointer = { fx: 0.5, fy: 0.5 }
// The pointer is kept this far from the edge of the area while it moves.
export const EDGE_PX = 40

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high)

// The biggest the picture can be drawn inside the area without cutting it, keeping its shape.
export function fit(area: Size, picture: Size): Size {
  if (area.width <= 0 || area.height <= 0 || picture.width <= 0 || picture.height <= 0) {
    return { width: 0, height: 0 }
  }
  const ratio = Math.min(area.width / picture.width, area.height / picture.height)
  return { width: picture.width * ratio, height: picture.height * ratio }
}

// Along one axis: a picture smaller than the area stays in the middle; a bigger one cannot leave a gap at either edge.
function limit(offset: number, area: number, base: number, scale: number): number {
  const shown = base * scale
  if (shown <= area) return 0
  const slack = (shown - area) / 2
  return clamp(offset, -slack, slack)
}

export function clampView(view: View, area: Size, base: Size): View {
  const scale = clamp(view.scale, MIN_SCALE, MAX_SCALE)
  return {
    scale,
    x: limit(view.x, area.width, base.width, scale),
    y: limit(view.y, area.height, base.height, scale),
  }
}

// Zooms by a factor around a point of the area (from its middle), so what is under the fingers stays there.
export function zoomAt(
  view: View,
  factor: number,
  around: { x: number; y: number },
  area: Size,
  base: Size,
): View {
  const scale = clamp(view.scale * factor, MIN_SCALE, MAX_SCALE)
  const real = scale / view.scale
  return clampView(
    {
      scale,
      x: around.x - real * (around.x - view.x),
      y: around.y - real * (around.y - view.y),
    },
    area,
    base,
  )
}

export function panBy(view: View, dx: number, dy: number, area: Size, base: Size): View {
  return clampView({ ...view, x: view.x + dx, y: view.y + dy }, area, base)
}

// Where the pointer is in the area, measured from the middle of the area.
export function pointerAt(pointer: Pointer, view: View, base: Size): { x: number; y: number } {
  return {
    x: view.x + (pointer.fx - 0.5) * base.width * view.scale,
    y: view.y + (pointer.fy - 0.5) * base.height * view.scale,
  }
}

// Pans just far enough that the pointer is inside the area and not nearer to its edge than EDGE_PX.
export function follow(view: View, pointer: Pointer, area: Size, base: Size): View {
  const at = pointerAt(pointer, view, base)
  const room = (extent: number) => Math.max(0, extent / 2 - EDGE_PX)
  const shift = (position: number, extent: number) => {
    const edge = room(extent)
    if (position > edge) return edge - position
    if (position < -edge) return -edge - position
    return 0
  }
  return clampView(
    { ...view, x: view.x + shift(at.x, area.width), y: view.y + shift(at.y, area.height) },
    area,
    base,
  )
}

const SLOW = 0.8
const FAST = 2.5
const RAMP = 1.2

// Moving the pointer faster than the finger's own speed lets a short swipe cross the screen and a slow one place it exactly.
export function accelerate(dx: number, dy: number, dt: number): { dx: number; dy: number } {
  const speed = dt > 0 ? Math.hypot(dx, dy) / dt : 0
  const gain = clamp(SLOW + speed * RAMP, SLOW, FAST)
  return { dx: dx * gain, dy: dy * gain }
}

// The pointer after a finger moved: by the accelerated distance over the size the picture is drawn at, kept inside the picture.
export function movePointer(
  pointer: Pointer,
  dx: number,
  dy: number,
  dt: number,
  shown: Size,
): Pointer {
  if (shown.width <= 0 || shown.height <= 0) return pointer
  const moved = accelerate(dx, dy, dt)
  return {
    fx: clamp(pointer.fx + moved.dx / shown.width, 0, 1),
    fy: clamp(pointer.fy + moved.dy / shown.height, 0, 1),
  }
}

// The pixel of the laptop's picture under the pointer.
export function toPixels(pointer: Pointer, picture: Size): { x: number; y: number } {
  return {
    x: clamp(Math.floor(pointer.fx * picture.width), 0, picture.width - 1),
    y: clamp(Math.floor(pointer.fy * picture.height), 0, picture.height - 1),
  }
}

// The same as a share of the picture, for a monitor change keeps the pointer where it is on screen.
export const fromPixels = (x: number, y: number, picture: Size): Pointer => ({
  fx: clamp(x / picture.width, 0, 1),
  fy: clamp(y / picture.height, 0, 1),
})

const NOTCH_PX = 40
const MAX_NOTCHES = 20

// Finger travel gathered so far, as wheel notches to send now and what is left over for the next move.
export function takeNotches(travel: number): { steps: number; rest: number } {
  const steps = clamp(Math.trunc(travel / NOTCH_PX), -MAX_NOTCHES, MAX_NOTCHES)
  return { steps, rest: travel - steps * NOTCH_PX }
}
