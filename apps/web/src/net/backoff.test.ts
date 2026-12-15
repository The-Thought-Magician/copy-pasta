import { describe, expect, it } from 'vitest'
import { retryDelay } from './backoff.ts'

describe('retryDelay', () => {
  it('starts near one second and doubles', () => {
    expect(retryDelay(0, () => 1)).toBe(1000)
    expect(retryDelay(1, () => 1)).toBe(2000)
    expect(retryDelay(3, () => 1)).toBe(8000)
  })

  it('never exceeds 30 seconds', () => {
    expect(retryDelay(5, () => 1)).toBe(30_000)
    expect(retryDelay(50, () => 1)).toBe(30_000)
  })

  it('jitters between half and all of the ceiling', () => {
    expect(retryDelay(2, () => 0)).toBe(2000)
    expect(retryDelay(2, () => 0.5)).toBe(3000)
    expect(retryDelay(50, () => 0)).toBe(15_000)
  })
})
