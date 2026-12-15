import { describe, expect, it } from 'vitest'
import { FakeTimers } from '../test/fakes.ts'
import { createWindows } from './window.ts'

const MIN = 60_000
const HOUR = 60 * MIN

function setup() {
  const timers = new FakeTimers()
  const ended: string[] = []
  const windows = createWindows({ timers, onEnd: (id) => ended.push(id) })
  return { timers, ended, windows }
}

describe('unlock window', () => {
  it('is closed until unlocked', () => {
    const { windows } = setup()
    expect(windows.isOpen('a')).toBe(false)
  })

  it('stays open while the owner acts at least every 15 minutes', () => {
    const { windows, timers, ended } = setup()
    windows.unlock('a')
    for (let i = 0; i < 10; i++) {
      timers.advance(14 * MIN)
      expect(windows.isOpen('a')).toBe(true)
      windows.touch('a')
    }
    expect(ended).toEqual([])
  })

  it('ends after 15 minutes without an action and says so', () => {
    const { windows, timers, ended } = setup()
    windows.unlock('a')
    timers.advance(15 * MIN - 1)
    expect(ended).toEqual([])
    timers.advance(1)
    expect(ended).toEqual(['a'])
    expect(windows.isOpen('a')).toBe(false)
  })

  it('counts from the last action, not from the unlock', () => {
    const { windows, timers, ended } = setup()
    windows.unlock('a')
    timers.advance(10 * MIN)
    windows.touch('a')
    timers.advance(10 * MIN)
    expect(ended).toEqual([])
    timers.advance(5 * MIN)
    expect(ended).toEqual(['a'])
  })

  it('ends 12 hours after the unlock even with constant use', () => {
    const { windows, timers, ended } = setup()
    windows.unlock('a')
    for (let elapsed = 0; elapsed < 12 * HOUR - 10 * MIN; elapsed += 10 * MIN) {
      timers.advance(10 * MIN)
      windows.touch('a')
    }
    expect(ended).toEqual([])
    timers.advance(10 * MIN)
    expect(ended).toEqual(['a'])
    expect(windows.isOpen('a')).toBe(false)
  })

  it('ends when checked after the deadline even if the timer has not fired', () => {
    const { windows, timers, ended } = setup()
    windows.unlock('a')
    timers.time += 16 * MIN
    expect(windows.isOpen('a')).toBe(false)
    expect(ended).toEqual(['a'])
    expect(timers.pending).toBe(0)
  })

  it('ignores touch when closed', () => {
    const { windows, timers } = setup()
    windows.touch('a')
    expect(windows.isOpen('a')).toBe(false)
    expect(timers.pending).toBe(0)
  })

  it('ends at once on lock and reports it once', () => {
    const { windows, ended, timers } = setup()
    windows.unlock('a')
    windows.lock('a')
    windows.lock('a')
    expect(ended).toEqual(['a'])
    expect(windows.isOpen('a')).toBe(false)
    expect(timers.pending).toBe(0)
  })

  it('keeps devices apart', () => {
    const { windows, timers, ended } = setup()
    windows.unlock('a')
    timers.advance(10 * MIN)
    windows.unlock('b')
    windows.lock('a')
    expect(windows.isOpen('b')).toBe(true)
    timers.advance(14 * MIN)
    expect(windows.isOpen('b')).toBe(true)
    timers.advance(1 * MIN)
    expect(ended).toEqual(['a', 'b'])
  })

  it('starts a fresh window when unlocked again', () => {
    const { windows, timers, ended } = setup()
    windows.unlock('a')
    timers.advance(14 * MIN)
    windows.unlock('a')
    timers.advance(14 * MIN)
    expect(ended).toEqual([])
    expect(timers.pending).toBe(1)
  })
})
