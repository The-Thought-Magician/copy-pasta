import { describe, expect, it, vi } from 'vitest'
import { detectPlatform, isStandalone, takePairingCode } from './boot.ts'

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

describe('detectPlatform', () => {
  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15', 'ios'],
    ['Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15', 'ios'],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126 Mobile', 'android'],
    ['Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/130.0', 'other'],
  ] as const)('reads %s as %s', (agent, platform) => {
    expect(detectPlatform(agent)).toBe(platform)
  })
})
