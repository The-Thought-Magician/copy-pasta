import { describe, expect, it, vi } from 'vitest'
import { isStandalone, takePairingCode } from './boot.ts'

describe('takePairingCode', () => {
  it('returns the code and removes the fragment from the address bar at once', () => {
    const replaceState = vi.fn()
    const code = takePairingCode(
      { hash: '#pair=abc_DEF-1', pathname: '/', search: '?x=1' },
      { replaceState },
    )
    expect(code).toBe('abc_DEF-1')
    expect(replaceState).toHaveBeenCalledWith(null, '', '/?x=1')
  })

  it('leaves other addresses alone', () => {
    const replaceState = vi.fn()
    expect(
      takePairingCode({ hash: '', pathname: '/', search: '' }, { replaceState }),
    ).toBeUndefined()
    expect(
      takePairingCode({ hash: '#other', pathname: '/', search: '' }, { replaceState }),
    ).toBeUndefined()
    expect(replaceState).not.toHaveBeenCalled()
  })
})

describe('isStandalone', () => {
  const win = (standalone: boolean | undefined, display: boolean) => ({
    navigator: { standalone },
    matchMedia: (query: string) => ({ matches: display && query === '(display-mode: standalone)' }),
  })

  it('is true for the iPhone flag or the display mode', () => {
    expect(isStandalone(win(true, false))).toBe(true)
    expect(isStandalone(win(undefined, true))).toBe(true)
  })

  it('is false in a browser tab', () => {
    expect(isStandalone(win(false, false))).toBe(false)
    expect(isStandalone(win(undefined, false))).toBe(false)
  })
})
