import { describe, expect, it } from 'vitest'
import {
  accelerate,
  clampView,
  EDGE_PX,
  fit,
  follow,
  fromPixels,
  HOME,
  MAX_SCALE,
  movePointer,
  panBy,
  pointerAt,
  takeNotches,
  toPixels,
  zoomAt,
} from './trackpad.ts'

const area = { width: 400, height: 600 }
const base = fit(area, { width: 1600, height: 900 })

describe('fitting the picture', () => {
  it('keeps the shape and leaves bands above and below', () => {
    expect(base).toEqual({ width: 400, height: 225 })
    expect(fit({ width: 800, height: 200 }, { width: 100, height: 100 })).toEqual({
      width: 200,
      height: 200,
    })
  })

  it('is empty when there is no room or no picture', () => {
    expect(fit({ width: 0, height: 10 }, { width: 5, height: 5 })).toEqual({ width: 0, height: 0 })
    expect(fit({ width: 10, height: 0 }, { width: 5, height: 5 })).toEqual({ width: 0, height: 0 })
    expect(fit({ width: 10, height: 10 }, { width: 0, height: 5 })).toEqual({ width: 0, height: 0 })
    expect(fit({ width: 10, height: 10 }, { width: 5, height: 0 })).toEqual({ width: 0, height: 0 })
  })
})

describe('zoom and pan', () => {
  it('keeps the picture in the middle while it is smaller than the area', () => {
    expect(clampView({ scale: 1, x: 50, y: -30 }, area, base)).toEqual(HOME)
    expect(clampView({ scale: 2, x: 50, y: 30 }, area, base)).toEqual({ scale: 2, x: 50, y: 0 })
  })

  it('does not let the edge of a bigger picture leave the area', () => {
    const view = clampView({ scale: 3, x: 900, y: -900 }, area, base)
    expect(view).toEqual({ scale: 3, x: 400, y: -37.5 })
    expect(clampView({ scale: 9, x: 0, y: 0 }, area, base).scale).toBe(MAX_SCALE)
    expect(clampView({ scale: 0.2, x: 0, y: 0 }, area, base).scale).toBe(1)
  })

  it('zooms around the point under the fingers', () => {
    const view = zoomAt(HOME, 2, { x: 100, y: 0 }, area, base)
    expect(view).toEqual({ scale: 2, x: -100, y: 0 })
    const big = zoomAt(HOME, 4, { x: 100, y: 0 }, area, base)
    expect(big).toEqual({ scale: 4, x: -300, y: 0 })
    // The point of the picture that was under the fingers still is.
    expect((100 - big.x) / big.scale).toBe((100 - HOME.x) / HOME.scale)
  })

  it('does not zoom past the limits, and says where it stayed', () => {
    const max = zoomAt({ scale: 4, x: 0, y: 0 }, 10, { x: 0, y: 0 }, area, base)
    expect(max.scale).toBe(MAX_SCALE)
    const min = zoomAt({ scale: 1.5, x: 0, y: 0 }, 0.1, { x: 0, y: 0 }, area, base)
    expect(min).toEqual(HOME)
  })

  it('pans and stays inside the picture', () => {
    const start = { scale: 3, x: 0, y: 0 }
    expect(panBy(start, 50, 0, area, base)).toEqual({ scale: 3, x: 50, y: 0 })
    expect(panBy(start, 5000, 0, area, base).x).toBe(400)
  })
})

describe('the pointer on the screen', () => {
  it('is in the middle at first, and moves with the zoom', () => {
    expect(pointerAt({ fx: 0.5, fy: 0.5 }, HOME, base)).toEqual({ x: 0, y: 0 })
    expect(pointerAt({ fx: 1, fy: 0 }, HOME, base)).toEqual({ x: 200, y: -112.5 })
    expect(pointerAt({ fx: 1, fy: 0 }, { scale: 2, x: -100, y: 10 }, base)).toEqual({
      x: 300,
      y: -215,
    })
  })

  it('makes the picture follow when the pointer nears an edge', () => {
    const zoomed = { scale: 3, x: 0, y: 0 }
    const right = follow(zoomed, { fx: 0.8, fy: 0.5 }, area, base)
    expect(pointerAt({ fx: 0.8, fy: 0.5 }, right, base).x).toBeCloseTo(area.width / 2 - EDGE_PX)
    const left = follow(zoomed, { fx: 0.2, fy: 0.5 }, area, base)
    expect(pointerAt({ fx: 0.2, fy: 0.5 }, left, base).x).toBeCloseTo(-(area.width / 2 - EDGE_PX))
    const low = follow(zoomed, { fx: 0.5, fy: 0 }, area, base)
    expect(pointerAt({ fx: 0.5, fy: 0 }, low, base).y).toBeLessThanOrEqual(0)
  })

  it('does not move the picture while the pointer is well inside', () => {
    const zoomed = { scale: 3, x: 10, y: 0 }
    expect(follow(zoomed, { fx: 0.5, fy: 0.5 }, area, base)).toEqual(zoomed)
  })

  it('stays put in a tiny area', () => {
    const tiny = { width: 30, height: 30 }
    expect(follow(HOME, { fx: 1, fy: 1 }, tiny, fit(tiny, { width: 10, height: 10 }))).toEqual(HOME)
  })
})

describe('moving the pointer', () => {
  it('goes further for a fast swipe than for a slow one', () => {
    const slow = accelerate(10, 0, 100)
    const fast = accelerate(100, 0, 10)
    expect(slow.dx).toBeCloseTo(10 * 0.92)
    expect(fast.dx).toBeCloseTo(100 * 2.5)
    expect(accelerate(0, 0, 0)).toEqual({ dx: 0, dy: 0 })
    expect(accelerate(10, 0, 0).dx).toBeCloseTo(8)
  })

  it('moves by the share of the picture that the finger covered', () => {
    const gone = accelerate(40, -22.5, 100)
    const next = movePointer({ fx: 0.5, fy: 0.5 }, 40, -22.5, 100, base)
    expect(next.fx).toBeCloseTo(0.5 + gone.dx / 400)
    expect(next.fy).toBeCloseTo(0.5 + gone.dy / 225)
  })

  it('stops at the edges of the picture', () => {
    expect(movePointer({ fx: 0.9, fy: 0.1 }, 900, -900, 10, base)).toEqual({ fx: 1, fy: 0 })
  })

  it('does not move when the picture has no size', () => {
    const at = { fx: 0.3, fy: 0.4 }
    expect(movePointer(at, 10, 10, 10, { width: 0, height: 5 })).toBe(at)
    expect(movePointer(at, 10, 10, 10, { width: 5, height: 0 })).toBe(at)
  })
})

describe('the place in the laptop picture', () => {
  const picture = { width: 1600, height: 900 }

  it('is the pixel under the pointer, never outside the picture', () => {
    expect(toPixels({ fx: 0.5, fy: 0.5 }, picture)).toEqual({ x: 800, y: 450 })
    expect(toPixels({ fx: 0, fy: 0 }, picture)).toEqual({ x: 0, y: 0 })
    expect(toPixels({ fx: 1, fy: 1 }, picture)).toEqual({ x: 1599, y: 899 })
  })

  it('keeps the same share when the picture changes size', () => {
    expect(toPixels({ fx: 0.25, fy: 0.5 }, { width: 1280, height: 720 })).toEqual({
      x: 320,
      y: 360,
    })
    expect(fromPixels(400, 450, picture)).toEqual({ fx: 0.25, fy: 0.5 })
    expect(fromPixels(-5, 9000, picture)).toEqual({ fx: 0, fy: 1 })
  })
})

describe('scrolling', () => {
  it('turns finger travel into notches and keeps the rest', () => {
    expect(takeNotches(25)).toEqual({ steps: 0, rest: 25 })
    expect(takeNotches(-95)).toEqual({ steps: -2, rest: -15 })
    expect(takeNotches(130)).toEqual({ steps: 3, rest: 10 })
  })

  it('sends at most twenty notches at once', () => {
    expect(takeNotches(4000)).toEqual({ steps: 20, rest: 3200 })
  })
})
