import { describe, expect, it } from 'vitest'
import { FakeTimers } from '../test/fakes.ts'
import { every, realTimers } from './timers.ts'

describe('realTimers', () => {
  it('reports the wall clock', () => {
    expect(Math.abs(realTimers.now() - Date.now())).toBeLessThan(50)
  })

  it('runs a callback after the delay', async () => {
    await new Promise<void>((resolve) => realTimers.after(5, resolve))
  })

  it('does not run a cancelled callback', async () => {
    let ran = false
    const cancel = realTimers.after(5, () => {
      ran = true
    })
    cancel()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(ran).toBe(false)
  })
})

describe('every', () => {
  it('calls the function at each interval until cancelled', () => {
    const timers = new FakeTimers()
    let calls = 0
    const cancel = every(timers, 100, () => {
      calls += 1
    })
    timers.advance(99)
    expect(calls).toBe(0)
    timers.advance(1)
    timers.advance(200)
    expect(calls).toBe(3)
    cancel()
    timers.advance(1000)
    expect(calls).toBe(3)
    expect(timers.pending).toBe(0)
  })

  it('can be cancelled before the first call', () => {
    const timers = new FakeTimers()
    every(timers, 100, () => {
      throw new Error('must not run')
    })()
    timers.advance(1000)
    expect(timers.pending).toBe(0)
  })
})
