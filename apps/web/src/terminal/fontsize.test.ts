import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadFont, saveFont } from './fontsize.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('terminal font size', () => {
  it('starts at 14 and remembers a size for each laptop', () => {
    expect(loadFont('a')).toBe(14)
    saveFont('a', 18)
    saveFont('b', 11)
    expect(loadFont('a')).toBe(18)
    expect(loadFont('b')).toBe(11)
  })

  it('keeps what it saves within range, and ignores junk', () => {
    saveFont('a', 99)
    expect(loadFont('a')).toBe(22)
    localStorage.setItem('copy-pasta:termfont:a', 'big')
    expect(loadFont('a')).toBe(14)
  })

  it('falls back when the phone refuses storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(loadFont('a')).toBe(14)
    expect(() => saveFont('a', 12)).not.toThrow()
  })

  it('falls back when there is no storage at all', () => {
    vi.stubGlobal('localStorage', undefined)
    expect(loadFont('a')).toBe(14)
    expect(() => saveFont('a', 12)).not.toThrow()
  })

  it('falls back when reaching storage throws', () => {
    vi.spyOn(globalThis, 'localStorage', 'get').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(loadFont('a')).toBe(14)
  })
})
