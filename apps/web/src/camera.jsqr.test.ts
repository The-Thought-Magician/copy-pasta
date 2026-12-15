import { describe, expect, it, vi } from 'vitest'

vi.mock('jsqr', () => ({ default: () => ({ data: 'pair-code' }) }))

describe('decodeQr with a code in the picture', () => {
  it('returns its text', async () => {
    const { decodeQr } = await import('./camera.ts')
    expect(decodeQr(new Uint8ClampedArray(4), 1, 1)).toBe('pair-code')
  })
})
