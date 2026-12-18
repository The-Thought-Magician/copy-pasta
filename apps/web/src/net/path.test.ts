import { afterEach, describe, expect, it, vi } from 'vitest'
import { getPath, isFastPath, setPath, subscribePath } from './path.ts'

afterEach(() => setPath('relay'))

describe('the path', () => {
  it('starts on the relay, which is not fast', () => {
    expect(getPath()).toBe('relay')
    expect(isFastPath()).toBe(false)
  })

  it('is fast on the direct path and through TURN, and tells listeners only about a change', () => {
    const listener = vi.fn()
    const stop = subscribePath(listener)
    setPath('direct')
    expect(isFastPath()).toBe(true)
    setPath('direct')
    setPath('turn')
    expect(getPath()).toBe('turn')
    expect(isFastPath()).toBe(true)
    expect(listener).toHaveBeenCalledTimes(2)
    stop()
    setPath('relay')
    expect(listener).toHaveBeenCalledTimes(2)
  })
})
