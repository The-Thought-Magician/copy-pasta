import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMode, saveMode, saveTipSeen, tipSeen } from './screenPrefs.ts'

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

describe('the input mode', () => {
  it('is the trackpad until touch is chosen, and then touch', () => {
    expect(loadMode()).toBe('trackpad')
    saveMode('touch')
    expect(loadMode()).toBe('touch')
    saveMode('trackpad')
    expect(loadMode()).toBe('trackpad')
  })

  it('is the trackpad for a value it does not know', () => {
    localStorage.setItem('copy-pasta:screen-mode', 'mouse')
    expect(loadMode()).toBe('trackpad')
  })
})

describe('the tip', () => {
  it('is new until it was seen', () => {
    expect(tipSeen()).toBe(false)
    saveTipSeen()
    expect(tipSeen()).toBe(true)
  })
})

describe('a phone that cannot keep anything', () => {
  it('still works, with the usual choices', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(loadMode()).toBe('trackpad')
    expect(tipSeen()).toBe(false)
    expect(() => saveMode('touch')).not.toThrow()
    expect(() => saveTipSeen()).not.toThrow()
  })

  it('works when the browser refuses to give out its storage', () => {
    vi.spyOn(globalThis, 'localStorage', 'get').mockImplementation(() => {
      throw new Error('no storage')
    })
    expect(loadMode()).toBe('trackpad')
    expect(() => saveTipSeen()).not.toThrow()
  })

  it('works when there is no storage at all', () => {
    vi.stubGlobal('localStorage', undefined)
    expect(loadMode()).toBe('trackpad')
    expect(() => saveMode('touch')).not.toThrow()
    vi.unstubAllGlobals()
  })
})
