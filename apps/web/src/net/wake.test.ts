import { describe, expect, it, vi } from 'vitest'
import { browserWake } from './wake.ts'

function setup(visibility: DocumentVisibilityState = 'visible') {
  const win = new EventTarget()
  const doc = Object.assign(new EventTarget(), { visibilityState: visibility })
  const clock = { now: 1000 }
  const callback = vi.fn()
  const off = browserWake(win, doc, () => clock.now)(callback)
  const hide = () => {
    doc.visibilityState = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
  }
  const show = () => {
    doc.visibilityState = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
  }
  return { win, doc, callback, off, clock, hide, show }
}

describe('browserWake', () => {
  it('fires when the phone comes back online', () => {
    const { win, callback } = setup()
    win.dispatchEvent(new Event('online'))
    expect(callback).toHaveBeenCalledOnce()
    expect(callback).toHaveBeenCalledWith(0)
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

  it('says how long the app was hidden when it comes back', () => {
    const { clock, hide, show, callback } = setup()
    hide()
    clock.now += 50_000
    show()
    expect(callback).toHaveBeenCalledOnce()
    expect(callback).toHaveBeenCalledWith(50_000)
  })

  it('reports zero when it was never seen hidden', () => {
    const { show, callback } = setup()
    show()
    expect(callback).toHaveBeenCalledWith(0)
  })

  it('forgets the hidden time once it has been reported', () => {
    const { clock, hide, show, callback } = setup()
    hide()
    clock.now += 50_000
    show()
    clock.now += 10_000
    show()
    expect(callback).toHaveBeenLastCalledWith(0)
  })
})
