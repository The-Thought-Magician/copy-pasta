import { describe, expect, it, vi } from 'vitest'
import { browserWake } from './wake.ts'

function setup(visibility: DocumentVisibilityState = 'visible') {
  const win = new EventTarget()
  const doc = Object.assign(new EventTarget(), { visibilityState: visibility })
  const callback = vi.fn()
  const off = browserWake(win, doc)(callback)
  return { win, doc, callback, off }
}

describe('browserWake', () => {
  it('fires when the phone comes back online', () => {
    const { win, callback } = setup()
    win.dispatchEvent(new Event('online'))
    expect(callback).toHaveBeenCalledOnce()
  })

  it('fires when the app becomes visible, not when it is hidden', () => {
    const { doc, callback } = setup()
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(callback).toHaveBeenCalledOnce()
    doc.visibilityState = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(callback).toHaveBeenCalledOnce()
  })

  it('stops after unsubscribe', () => {
    const { win, doc, callback, off } = setup()
    off()
    win.dispatchEvent(new Event('online'))
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(callback).not.toHaveBeenCalled()
  })
})
