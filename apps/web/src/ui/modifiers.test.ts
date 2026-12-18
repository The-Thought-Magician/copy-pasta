import { describe, expect, it } from 'vitest'
import { active, anyHeld, LOCK_WINDOW_MS, NONE_HELD, OFF, spend, tap } from './modifiers.ts'

describe('a modifier key', () => {
  it('is on for one key after one tap', () => {
    const held = tap(NONE_HELD, 'ctrl', 1000)
    expect(held.ctrl).toEqual({ hold: 'once', at: 1000 })
    expect(active(held)).toEqual(['ctrl'])
    expect(anyHeld(held)).toBe(true)
  })

  it('is locked by a second tap inside the window', () => {
    const once = tap(NONE_HELD, 'alt', 1000)
    expect(tap(once, 'alt', 1000 + LOCK_WINDOW_MS).alt.hold).toBe('locked')
  })

  it('goes off with a slow second tap, and with a tap on a locked key', () => {
    const once = tap(NONE_HELD, 'shift', 1000)
    expect(tap(once, 'shift', 1001 + LOCK_WINDOW_MS).shift).toEqual(OFF)
    const locked = tap(once, 'shift', 1100)
    expect(tap(locked, 'shift', 1200).shift).toEqual(OFF)
  })

  it('is spent by a key when it was on for one key, and kept when locked', () => {
    let held = tap(NONE_HELD, 'ctrl', 0)
    held = tap(held, 'win', 5000)
    held = tap(held, 'win', 5100)
    const after = spend(held)
    expect(after.ctrl).toEqual(OFF)
    expect(after.win.hold).toBe('locked')
    expect(active(after)).toEqual(['win'])
  })

  it('lists nothing when nothing is on', () => {
    expect(active(NONE_HELD)).toEqual([])
    expect(anyHeld(NONE_HELD)).toBe(false)
  })

  it('lists the modifiers in a fixed order', () => {
    let held = tap(NONE_HELD, 'win', 0)
    held = tap(held, 'shift', 0)
    held = tap(held, 'ctrl', 0)
    expect(active(held)).toEqual(['ctrl', 'shift', 'win'])
  })
})
