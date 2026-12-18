import { describe, expect, it } from 'vitest'
import {
  ARROWS,
  clampFont,
  FLICK_MS,
  flick,
  mayScroll,
  pinchFont,
  rowHeight,
  spread,
} from './gestures.ts'

const at = (x: number, y: number, t: number) => ({ x, y, t })

describe('flick', () => {
  it.each([
    ['up', at(100, 100, 0), at(100, 50, 100)],
    ['down', at(100, 100, 0), at(100, 150, 100)],
    ['left', at(100, 100, 0), at(50, 100, 100)],
    ['right', at(100, 100, 0), at(150, 100, 100)],
  ] as const)('names a quick stroke %s', (direction, from, to) => {
    expect(flick(from, to)).toBe(direction)
  })

  it('picks the longer axis, and vertical when they tie', () => {
    expect(flick(at(0, 0, 0), at(60, -40, 50))).toBe('right')
    expect(flick(at(0, 0, 0), at(-40, 40, 50))).toBe('down')
  })

  it('ignores a stroke of 30 px or less', () => {
    expect(flick(at(0, 0, 0), at(0, -30, 50))).toBeUndefined()
    expect(flick(at(0, 0, 0), at(0, -31, 50))).toBe('up')
  })

  it('ignores a stroke longer than 80 px, which is a scroll', () => {
    expect(flick(at(0, 0, 0), at(0, -80, 50))).toBe('up')
    expect(flick(at(0, 0, 0), at(0, -81, 50))).toBeUndefined()
  })

  it('ignores a slow stroke', () => {
    expect(flick(at(0, 0, 0), at(0, -60, FLICK_MS))).toBeUndefined()
    expect(flick(at(0, 0, 0), at(0, -60, FLICK_MS - 1))).toBe('up')
  })

  it('has the arrow keys the key row sends', () => {
    expect(ARROWS).toEqual({
      up: '\u001b[A',
      down: '\u001b[B',
      right: '\u001b[C',
      left: '\u001b[D',
    })
  })
})

describe('mayScroll', () => {
  it('waits until the stroke can no longer be a flick', () => {
    expect(mayScroll(at(0, 0, 1000), at(0, -50, 1000 + FLICK_MS - 1))).toBe(false)
    expect(mayScroll(at(0, 0, 1000), at(0, -50, 1000 + FLICK_MS))).toBe(true)
  })

  it('does not wait once the stroke is too long to be a flick', () => {
    expect(mayScroll(at(0, 0, 0), at(0, -80, 10))).toBe(false)
    expect(mayScroll(at(0, 0, 0), at(0, -81, 10))).toBe(true)
    expect(mayScroll(at(0, 0, 0), at(81, 0, 10))).toBe(true)
  })
})

describe('font size', () => {
  it('keeps to 10 through 22 and whole numbers', () => {
    expect(clampFont(3)).toBe(10)
    expect(clampFont(40)).toBe(22)
    expect(clampFont(14.6)).toBe(15)
  })

  it('follows the spread of two fingers', () => {
    expect(pinchFont(14, 100, 150)).toBe(21)
    expect(pinchFont(14, 100, 50)).toBe(10)
    expect(pinchFont(14, 100, 400)).toBe(22)
  })

  it('stays put when the fingers started on one spot', () => {
    expect(pinchFont(14, 0, 80)).toBe(14)
  })

  it('measures the spread of two fingers', () => {
    expect(spread({ clientX: 0, clientY: 0 }, { clientX: 3, clientY: 4 })).toBe(5)
  })

  it('scales the row height with the font', () => {
    expect(rowHeight(14)).toBe(17)
    expect(rowHeight(22)).toBe(27)
  })
})
