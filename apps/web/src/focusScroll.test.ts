import { afterEach, describe, expect, it, vi } from 'vitest'
import { keepFocusVisible } from './focusScroll.ts'

let stop = () => {}
afterEach(() => {
  stop()
  document.body.innerHTML = ''
})

function setup(markup: string) {
  document.body.innerHTML = markup
  const scroll = vi.fn()
  for (const element of document.querySelectorAll('*')) {
    ;(element as HTMLElement).scrollIntoView = scroll
  }
  stop = keepFocusVisible(document)
  return scroll
}

describe('keepFocusVisible', () => {
  it('scrolls a focused field to the nearest edge', () => {
    const scroll = setup('<div class="panel-area"><input id="a"></div>')
    document.getElementById('a')?.focus()
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
  })

  it('works in the devices screen too', () => {
    const scroll = setup('<section class="devices-screen"><button id="a">x</button></section>')
    document.getElementById('a')?.focus()
    expect(scroll).toHaveBeenCalledOnce()
  })

  it('leaves the terminal, the screen picture and things outside the tabs alone', () => {
    const scroll = setup(
      '<div class="panel-area"><div class="terminal"><input id="a"></div><div class="desk-view" tabindex="0" id="b"></div></div><input id="c">',
    )
    document.getElementById('a')?.focus()
    document.getElementById('b')?.focus()
    document.getElementById('c')?.focus()
    expect(scroll).not.toHaveBeenCalled()
  })

  it('ignores a focus event that is not on an element, and stops when told', () => {
    const scroll = setup('<div class="panel-area"><input id="a"></div>')
    document.dispatchEvent(new FocusEvent('focusin'))
    expect(scroll).not.toHaveBeenCalled()
    stop()
    document.getElementById('a')?.focus()
    expect(scroll).not.toHaveBeenCalled()
  })
})
