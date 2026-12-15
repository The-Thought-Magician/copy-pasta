import { describe, expect, it, vi } from 'vitest'
import { registerServiceWorker } from './register.ts'

function setup(supported = true) {
  const update = vi.fn(async () => {})
  const register = vi.fn(async () => ({ update }))
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible' as DocumentVisibilityState,
  })
  const nav = supported ? { serviceWorker: { register } } : {}
  return { update, register, doc, done: registerServiceWorker(nav, doc) }
}

describe('registerServiceWorker', () => {
  it('registers /sw.js', async () => {
    const s = setup()
    await s.done
    expect(s.register).toHaveBeenCalledWith('/sw.js')
  })

  it('looks for a new version each time the app comes to the front', async () => {
    const s = setup()
    await s.done
    s.doc.dispatchEvent(new Event('visibilitychange'))
    expect(s.update).toHaveBeenCalledOnce()
    s.doc.visibilityState = 'hidden'
    s.doc.dispatchEvent(new Event('visibilitychange'))
    expect(s.update).toHaveBeenCalledOnce()
  })

  it('does nothing without service worker support', async () => {
    const s = setup(false)
    await s.done
    expect(s.register).not.toHaveBeenCalled()
  })

  it('stays quiet when registration fails', async () => {
    const register = vi.fn(async () => {
      throw new Error('blocked')
    })
    await expect(
      registerServiceWorker({ serviceWorker: { register } }, new EventTarget() as never),
    ).resolves.toBeUndefined()
  })
})
