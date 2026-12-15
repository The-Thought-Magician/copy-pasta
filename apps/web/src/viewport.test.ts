import { describe, expect, it, vi } from 'vitest'
import { browserViewport } from './viewport.ts'

function setup(withVisual: boolean) {
  const win = Object.assign(new EventTarget(), {
    innerHeight: 800,
    visualViewport: withVisual
      ? Object.assign(new EventTarget(), { height: 500 })
      : null,
  })
  return { win, viewport: browserViewport(win) }
}

describe('browserViewport', () => {
  it('reports the visible height while the keyboard is open', () => {
    expect(setup(true).viewport.height()).toBe(500)
  })

  it('falls back to the window height', () => {
    expect(setup(false).viewport.height()).toBe(800)
  })

  it('notifies on rotation, resize and keyboard changes until unsubscribed', () => {
    const { win, viewport } = setup(true)
    const listener = vi.fn()
    const off = viewport.subscribe(listener)
    win.dispatchEvent(new Event('resize'))
    win.dispatchEvent(new Event('orientationchange'))
    win.visualViewport?.dispatchEvent(new Event('resize'))
    expect(listener).toHaveBeenCalledTimes(3)
    off()
    win.dispatchEvent(new Event('resize'))
    win.visualViewport?.dispatchEvent(new Event('resize'))
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('works without a visual viewport', () => {
    const { win, viewport } = setup(false)
    const listener = vi.fn()
    const off = viewport.subscribe(listener)
    win.dispatchEvent(new Event('resize'))
    expect(listener).toHaveBeenCalledOnce()
    off()
  })
})
