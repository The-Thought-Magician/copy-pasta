import { describe, expect, it } from 'vitest'
import { realTimers } from './timers.ts'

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
