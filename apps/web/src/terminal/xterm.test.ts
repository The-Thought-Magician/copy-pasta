import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createXterm, linkHandler } from './xterm.ts'

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function setup() {
  const container = document.createElement('div')
  document.body.append(container)
  return { container, handle: createXterm(container) }
}

describe('createXterm', () => {
  it('draws what it is given', async () => {
    const { container, handle } = setup()
    await handle.write('hello world')
    await vi.waitFor(() => expect(container.textContent).toContain('hello world'))
    handle.dispose()
  })

  it('reports typed input', () => {
    const { handle } = setup()
    const seen: string[] = []
    const off = handle.onData((data) => seen.push(data))
    const textarea = document.querySelector('textarea')
    textarea?.dispatchEvent(new Event('focus'))
    handle.type('a')
    expect(seen).toEqual(['a'])
    off()
    handle.type('b')
    expect(seen).toEqual(['a'])
    handle.dispose()
  })

  it('pastes through the terminal, so line breaks become returns', () => {
    const { handle } = setup()
    const seen: string[] = []
    handle.onData((data) => seen.push(data))
    handle.paste('one\ntwo')
    expect(seen).toEqual(['one\rtwo'])
    handle.dispose()
  })

  it('brackets a paste when the shell asked for it', async () => {
    const { handle } = setup()
    const seen: string[] = []
    handle.onData((data) => seen.push(data))
    await handle.write('\u001b[?2004h')
    handle.paste('one\ntwo')
    expect(seen).toEqual(['\u001b[200~one\rtwo\u001b[201~'])
    handle.dispose()
  })

  it('reports its size after fitting', () => {
    const { handle } = setup()
    const size = handle.fit()
    expect(size.cols).toBeGreaterThanOrEqual(2)
    expect(size.rows).toBeGreaterThanOrEqual(1)
    handle.dispose()
  })

  it('takes focus', () => {
    const { handle } = setup()
    handle.focus()
    expect(document.activeElement?.tagName).toBe('TEXTAREA')
    handle.dispose()
  })

  it('swallows clipboard escape sequences', async () => {
    const write = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: write },
      configurable: true,
    })
    const { handle } = setup()
    await handle.write('\u001b]52;c;aGVsbG8=\u0007')
    expect(write).not.toHaveBeenCalled()
    handle.dispose()
  })

  describe('finger scrolling', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    // A drag is slow: every move comes a while after the last, so none of it is a flick.
    function touch(container: HTMLElement, type: string, ...ys: number[]) {
      if (type === 'touchmove') vi.advanceTimersByTime(300)
      const event = new Event(type, { bubbles: true })
      Object.defineProperty(event, 'touches', {
        value: ys.map((clientY) => ({ clientX: 0, clientY })),
      })
      container.dispatchEvent(event)
    }

    it('scrolls back when a finger swipes down, and forward when it swipes up', () => {
      const scroll = vi.spyOn(Terminal.prototype, 'scrollLines')
      const { container, handle } = setup()
      touch(container, 'touchstart', 100)
      touch(container, 'touchmove', 100 + 17 * 5 + 3)
      expect(scroll).toHaveBeenLastCalledWith(-5)
      touch(container, 'touchmove', 100 + 17 * 5 - 17 * 2)
      expect(scroll).toHaveBeenLastCalledWith(2)
      expect(scroll).toHaveBeenCalledTimes(2)
      handle.dispose()
    })

    describe('when the shell has mouse tracking on', () => {
      async function tracked() {
        const made = setup()
        const wheels: WheelEvent[] = []
        made.container.addEventListener('wheel', (event) => wheels.push(event), true)
        await made.handle.write('\u001b[?1000h\u001b[?1006h')
        return { ...made, wheels }
      }

      it('sends one wheel step per three rows of finger travel, in the direction of the swipe', async () => {
        const scroll = vi.spyOn(Terminal.prototype, 'scrollLines')
        const { container, handle, wheels } = await tracked()
        touch(container, 'touchstart', 100)
        touch(container, 'touchmove', 100 + 51 * 2 + 5)
        expect(wheels.map((event) => Math.sign(event.deltaY))).toEqual([-1, -1])
        touch(container, 'touchmove', 100 + 51 * 2 - 51)
        expect(wheels.map((event) => Math.sign(event.deltaY))).toEqual([-1, -1, 1])
        expect(scroll).not.toHaveBeenCalled()
        handle.dispose()
      })

      it('remembers that the shell may be scrolled back until the next input', async () => {
        const { container, handle } = await tracked()
        expect(handle.takeScrolled()).toBe(false)
        touch(container, 'touchstart', 100)
        touch(container, 'touchmove', 160)
        expect(handle.takeScrolled()).toBe(true)
        expect(handle.takeScrolled()).toBe(false)
        handle.markScrolled()
        expect(handle.takeScrolled()).toBe(true)
        handle.dispose()
      })

      it('sends nothing for a move shorter than a step', async () => {
        const { container, handle, wheels } = await tracked()
        touch(container, 'touchstart', 100)
        touch(container, 'touchmove', 120)
        expect(wheels).toEqual([])
        handle.dispose()
      })

      it('sends nothing for a tap', async () => {
        const { container, handle, wheels } = await tracked()
        touch(container, 'touchstart', 100)
        touch(container, 'touchend')
        expect(wheels).toEqual([])
        expect(handle.takeScrolled()).toBe(false)
        handle.dispose()
      })
    })

    it('ignores a move that did not start on the terminal, a tiny move and a lifted finger', () => {
      const scroll = vi.spyOn(Terminal.prototype, 'scrollLines')
      const { container, handle } = setup()
      touch(container, 'touchmove', 500)
      touch(container, 'touchstart', 100)
      touch(container, 'touchmove', 105)
      touch(container, 'touchmove')
      touch(container, 'touchend')
      touch(container, 'touchmove', 500)
      expect(scroll).not.toHaveBeenCalled()
      handle.dispose()
    })
  })

  describe('a phone keyboard that composes', () => {
    function keyboard() {
      const made = setup()
      const seen: string[] = []
      made.handle.onData((data) => seen.push(data))
      const textarea = document.querySelector('textarea')
      if (!textarea) throw new Error('no textarea')
      textarea.focus()
      const fire = (event: Event) => textarea.dispatchEvent(event)
      const compose = (text: string) => {
        fire(new KeyboardEvent('keydown', { keyCode: 229, bubbles: true }))
        fire(new CompositionEvent('compositionstart', { data: '', bubbles: true }))
        fire(new CompositionEvent('compositionupdate', { data: text, bubbles: true }))
        fire(
          new InputEvent('beforeinput', {
            inputType: 'insertCompositionText',
            data: text,
            bubbles: true,
          }),
        )
        textarea.value = text
        fire(
          new InputEvent('input', {
            inputType: 'insertCompositionText',
            data: text,
            bubbles: true,
          }),
        )
      }
      const commit = () => fire(new CompositionEvent('compositionend', { data: '', bubbles: true }))
      const later = () => new Promise((resolve) => setTimeout(resolve, 20))
      return { ...made, seen, textarea, fire, compose, commit, later }
    }

    it('sends a word once when it ends, without a modifier', async () => {
      const { handle, seen, compose, commit, later } = keyboard()
      compose('dog')
      await later()
      expect(seen).toEqual([])
      commit()
      await later()
      expect(seen).toEqual(['dog'])
      handle.dispose()
    })

    it('sends the first letter at once while a modifier is on, and nothing more when the keyboard ends it', async () => {
      const { handle, seen, textarea, compose, commit, later } = keyboard()
      handle.takeNext(true)
      compose('d')
      expect(seen).toEqual(['d'])
      commit()
      await later()
      expect(seen).toEqual(['d'])
      expect(textarea.value).toBe('')
      handle.dispose()
    })

    it('sends a word in progress once when settled, and not again at its end', async () => {
      const { handle, seen, compose, commit, later } = keyboard()
      compose('dog')
      handle.settle()
      commit()
      await later()
      expect(seen).toEqual(['dog'])
      handle.dispose()
    })

    it('sends Enter alone when the box holds only the space', async () => {
      const { handle, seen, textarea, fire, compose, commit } = keyboard()
      compose('dog')
      commit()
      await vi.waitFor(() => expect(textarea.value).toBe(' '))
      fire(new KeyboardEvent('keydown', { keyCode: 229, bubbles: true }))
      fire(new KeyboardEvent('keyup', { keyCode: 229, bubbles: true }))
      fire(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(seen).toEqual(['dog', '\r'])
      expect(textarea.value).toBe(' ')
      handle.dispose()
    })

    it('lets the focus reports of the reset through as xterm sends them', async () => {
      const { handle, seen, compose, commit, later } = keyboard()
      await handle.write('\u001b[?1004h')
      compose('dog')
      handle.settle()
      commit()
      await later()
      expect(seen.slice(-3)).toEqual(['dog', '\u001b[O', '\u001b[I'])
      handle.dispose()
    })

    it('does not double a key from a physical keyboard while a modifier is on', async () => {
      const { handle, seen, fire, later } = keyboard()
      handle.takeNext(true)
      fire(new KeyboardEvent('keydown', { key: 'd', keyCode: 68, bubbles: true, cancelable: true }))
      await later()
      expect(seen).toEqual(['d'])
      handle.dispose()
    })
  })

  it('asks Android keyboards to compose less', () => {
    const { handle } = setup()
    const textarea = document.querySelector('textarea')
    expect(
      ['autocomplete', 'autocorrect', 'autocapitalize', 'spellcheck'].map((name) =>
        textarea?.getAttribute(name),
      ),
    ).toEqual(['off', 'off', 'off', 'false'])
    expect(textarea?.getAttribute('type')).toBeNull()
    handle.dispose()
  })

  it('fails loudly if xterm opens without an input element', () => {
    vi.spyOn(Terminal.prototype, 'open').mockImplementation(() => {})
    expect(() => createXterm(document.createElement('div'))).toThrow('without an input element')
  })

  it('never opens a link', () => {
    const open = vi.spyOn(window, 'open')
    linkHandler.activate(new MouseEvent('click'), 'https://example.com', {
      start: { x: 1, y: 1 },
      end: { x: 2, y: 1 },
    })
    expect(open).not.toHaveBeenCalled()
    expect(linkHandler.allowNonHttpProtocols).toBe(false)
  })
})

describe('taking text off the screen', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // A finger, which carries a point in both directions where the scroll tests only need one.
  function finger(container: HTMLElement, type: string, x: number, y: number) {
    const event = new Event(type, { bubbles: true, cancelable: true })
    // A finger that lifted is no longer among the touches.
    const touches = type === 'touchend' ? [] : [{ clientX: x, clientY: y }]
    Object.defineProperty(event, 'touches', { value: touches })
    container.dispatchEvent(event)
    return event
  }

  // Ten pixels a column and seventeen a row, which is roughly a phone at this font.
  function measure(container: HTMLElement, cols: number, rows: number) {
    const screen = container.querySelector('.xterm-screen')
    if (!screen) throw new Error('xterm opened without a screen')
    vi.spyOn(screen, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, cols * 10, rows * 17),
    )
  }

  it('selects the cells between where the finger went down and where it stopped', () => {
    const select = vi.spyOn(Terminal.prototype, 'select')
    const { container, handle } = setup()
    const { cols, rows } = handle.fit()
    measure(container, cols, rows)
    handle.setSelecting(true)
    finger(container, 'touchstart', 5, 5)
    expect(select).toHaveBeenLastCalledWith(0, 0, 1)
    finger(container, 'touchmove', 25, 22)
    expect(select).toHaveBeenLastCalledWith(0, 0, cols + 3)
    handle.dispose()
  })

  it('takes a drag the other way as the same selection', () => {
    const select = vi.spyOn(Terminal.prototype, 'select')
    const { container, handle } = setup()
    const { cols, rows } = handle.fit()
    measure(container, cols, rows)
    handle.setSelecting(true)
    finger(container, 'touchstart', 25, 22)
    finger(container, 'touchmove', 5, 5)
    expect(select).toHaveBeenLastCalledWith(0, 0, cols + 3)
    handle.dispose()
  })

  it('scrolls instead of selecting when select mode is off', () => {
    const select = vi.spyOn(Terminal.prototype, 'select')
    const scroll = vi.spyOn(Terminal.prototype, 'scrollLines')
    const { container, handle } = setup()
    const { cols, rows } = handle.fit()
    measure(container, cols, rows)
    handle.setSelecting(true)
    finger(container, 'touchstart', 5, 5)
    handle.setSelecting(false)
    finger(container, 'touchstart', 5, 5)
    vi.advanceTimersByTime(300)
    finger(container, 'touchmove', 5, 5 + 17 * 4)
    expect(select).toHaveBeenCalledTimes(1)
    expect(scroll).toHaveBeenLastCalledWith(-4)
    handle.dispose()
  })

  it('does not scroll while a finger is selecting', () => {
    const scroll = vi.spyOn(Terminal.prototype, 'scrollLines')
    const { container, handle } = setup()
    const { cols, rows } = handle.fit()
    measure(container, cols, rows)
    handle.setSelecting(true)
    finger(container, 'touchstart', 5, 5)
    finger(container, 'touchmove', 5, 5 + 17 * 4)
    expect(scroll).not.toHaveBeenCalled()
    handle.dispose()
  })

  it('gives back the text the finger selected', async () => {
    const { container, handle } = setup()
    const { cols, rows } = handle.fit()
    measure(container, cols, rows)
    await handle.write('hi')
    handle.setSelecting(true)
    finger(container, 'touchstart', 0, 0)
    finger(container, 'touchmove', cols * 10 - 1, 0)
    expect(handle.selection()).toBe('hi')
    handle.clearSelection()
    expect(handle.selection()).toBe('')
    handle.dispose()
  })

  it('gives the rows on screen, with a wrapped line kept in one piece', async () => {
    const { handle } = setup()
    const { cols, rows } = handle.fit()
    // One line longer than the row, which the terminal wraps onto the next one.
    const code = 'x'.repeat(cols + 5)
    await handle.write(`first\r\n${code}`)
    expect(handle.screen()).toBe(rows > 1 ? `first\n${code}` : 'first')
    handle.dispose()
  })

  it('reports a tap that stays in one cell, with its row, and not a drag or a scroll', () => {
    const { container, handle } = setup()
    const { cols, rows } = handle.fit()
    measure(container, cols, rows)
    const taps: number[] = []
    const off = handle.onTap((row) => taps.push(row))
    handle.setSelecting(true)
    finger(container, 'touchstart', 5, 17 * 2 + 5)
    finger(container, 'touchmove', 7, 17 * 2 + 9)
    finger(container, 'touchend', 7, 17 * 2 + 9)
    expect(taps).toEqual([2])
    finger(container, 'touchstart', 5, 5)
    finger(container, 'touchmove', 25, 5)
    finger(container, 'touchend', 25, 5)
    finger(container, 'touchstart', 5, 5)
    finger(container, 'touchmove', 5, 25)
    finger(container, 'touchend', 5, 25)
    expect(taps).toEqual([2])
    finger(container, 'touchstart', 5, 5)
    finger(container, 'touchend', 5, 5)
    expect(taps).toEqual([2, 0])
    off()
    finger(container, 'touchstart', 5, 5)
    finger(container, 'touchend', 5, 5)
    expect(taps).toEqual([2, 0])
    handle.dispose()
  })

  it('does not report a tap outside select mode, or after the finger left no cell', () => {
    const { container, handle } = setup()
    const { cols, rows } = handle.fit()
    measure(container, cols, rows)
    const taps: number[] = []
    handle.onTap((row) => taps.push(row))
    finger(container, 'touchstart', 5, 5)
    finger(container, 'touchend', 5, 5)
    handle.setSelecting(true)
    container.querySelector('.xterm-screen')?.remove()
    finger(container, 'touchstart', 5, 5)
    finger(container, 'touchend', 5, 5)
    expect(taps).toEqual([])
    handle.dispose()
  })

  it('gives one row as drawn', async () => {
    const { handle } = setup()
    handle.fit()
    await handle.write('first\r\nsecond   ')
    expect(handle.row(0)).toBe('first')
    expect(handle.row(1)).toBe('second')
    expect(handle.row(2)).toBe('')
    expect(handle.row(9999)).toBe('')
    handle.dispose()
  })

  it('selects nothing for a finger without a point, a drag with no start, or a screen not drawn yet', () => {
    const select = vi.spyOn(Terminal.prototype, 'select')
    const { container, handle } = setup()
    const { cols, rows } = handle.fit()
    measure(container, cols, rows)
    handle.setSelecting(true)
    finger(container, 'touchmove', 25, 22)
    for (const type of ['touchstart', 'touchmove']) {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'touches', { value: [] })
      container.dispatchEvent(event)
    }
    container.querySelector('.xterm-screen')?.remove()
    finger(container, 'touchstart', 5, 5)
    finger(container, 'touchmove', 25, 22)
    expect(select).not.toHaveBeenCalled()
    handle.dispose()
  })

  it('skips a row the buffer does not have', () => {
    const { handle } = setup()
    handle.fit()
    vi.spyOn(Terminal.prototype, 'buffer', 'get').mockReturnValue({
      active: { viewportY: 0, getLine: () => undefined },
    } as unknown as Terminal['buffer'])
    expect(handle.screen()).toBe('')
    vi.restoreAllMocks()
    handle.dispose()
  })

  it('gives nothing for a screen that has not been written to', () => {
    const { handle } = setup()
    expect(handle.screen()).toBe('')
    handle.dispose()
  })
})

describe('flicks and pinches', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  type Finger = { clientX: number; clientY: number }
  function touches(container: HTMLElement, type: string, ...fingers: Finger[]) {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'touches', { value: fingers })
    container.dispatchEvent(event)
    return event
  }
  const at = (clientX: number, clientY: number): Finger => ({ clientX, clientY })

  function flicks() {
    const made = setup()
    const seen: string[] = []
    made.handle.onFlick((direction) => seen.push(direction))
    return { ...made, seen }
  }

  it('reports a quick stroke in the direction the finger went', () => {
    const { container, handle, seen } = flicks()
    const stroke = (to: Finger) => {
      touches(container, 'touchstart', at(100, 100))
      vi.advanceTimersByTime(100)
      touches(container, 'touchmove', to)
      touches(container, 'touchend')
    }
    stroke(at(100, 40))
    stroke(at(100, 160))
    stroke(at(40, 100))
    stroke(at(160, 100))
    expect(seen).toEqual(['up', 'down', 'left', 'right'])
    handle.dispose()
  })

  it('does not scroll while a stroke could still be a flick', () => {
    const scroll = vi.spyOn(Terminal.prototype, 'scrollLines')
    const { container, handle } = flicks()
    touches(container, 'touchstart', at(100, 100))
    vi.advanceTimersByTime(100)
    touches(container, 'touchmove', at(100, 20))
    expect(scroll).not.toHaveBeenCalled()
    handle.dispose()
  })

  it('scrolls at once for a long quick swipe and sends no arrow, even if it ends short', () => {
    const scroll = vi.spyOn(Terminal.prototype, 'scrollLines')
    const { container, handle, seen } = flicks()
    touches(container, 'touchstart', at(100, 400))
    vi.advanceTimersByTime(10)
    touches(container, 'touchmove', at(100, 400 - 17 * 10))
    expect(scroll).toHaveBeenLastCalledWith(10)
    touches(container, 'touchmove', at(100, 400 - 40))
    touches(container, 'touchend')
    expect(seen).toEqual([])
    handle.dispose()
  })

  it('keeps scrolling for a slow drag and sends no arrow', () => {
    const scroll = vi.spyOn(Terminal.prototype, 'scrollLines')
    const { container, handle, seen } = flicks()
    touches(container, 'touchstart', at(100, 100))
    vi.advanceTimersByTime(400)
    touches(container, 'touchmove', at(100, 100 - 17 * 3))
    touches(container, 'touchend')
    expect(scroll).toHaveBeenLastCalledWith(3)
    expect(seen).toEqual([])
    handle.dispose()
  })

  it('sends nothing for a short stroke or a tap', () => {
    const { container, handle, seen } = flicks()
    touches(container, 'touchstart', at(100, 100))
    touches(container, 'touchmove', at(100, 80))
    touches(container, 'touchend')
    touches(container, 'touchstart', at(100, 100))
    touches(container, 'touchend')
    touches(container, 'touchstart')
    touches(container, 'touchend')
    expect(seen).toEqual([])
    handle.dispose()
  })

  it('stops reporting to a listener that left', () => {
    const { container, handle } = setup()
    const seen: string[] = []
    const off = handle.onFlick((direction) => seen.push(direction))
    off()
    touches(container, 'touchstart', at(100, 100))
    touches(container, 'touchmove', at(100, 20))
    touches(container, 'touchend')
    expect(seen).toEqual([])
    handle.dispose()
  })

  it('does not flick in select mode', () => {
    const { container, handle, seen } = flicks()
    handle.setSelecting(true)
    touches(container, 'touchstart', at(100, 100))
    touches(container, 'touchmove', at(100, 20))
    touches(container, 'touchend')
    expect(seen).toEqual([])
    handle.dispose()
  })

  it('changes the font size with two fingers, between 10 and 22', () => {
    const { container, handle } = setup()
    const sizes: number[] = []
    handle.onPinch((size) => sizes.push(size))
    expect(handle.fontSize()).toBe(14)
    touches(container, 'touchstart', at(0, 0), at(100, 0))
    const move = touches(container, 'touchmove', at(0, 0), at(150, 0))
    expect(move.defaultPrevented).toBe(true)
    touches(container, 'touchmove', at(0, 0), at(150, 0))
    touches(container, 'touchmove', at(0, 0), at(1000, 0))
    touches(container, 'touchmove', at(0, 0), at(10, 0))
    expect(sizes).toEqual([21, 22, 10])
    expect(handle.fontSize()).toBe(10)
    expect(container.querySelector('.xterm')).not.toBeNull()
    handle.dispose()
  })

  it('draws with the font it is given, kept in range', () => {
    const { handle } = setup()
    handle.setFontSize(18)
    expect(handle.fontSize()).toBe(18)
    handle.setFontSize(99)
    expect(handle.fontSize()).toBe(22)
    handle.dispose()
  })

  it('stops reporting a pinch to a listener that left', () => {
    const { container, handle } = setup()
    const sizes: number[] = []
    const off = handle.onPinch((size) => sizes.push(size))
    off()
    touches(container, 'touchstart', at(0, 0), at(100, 0))
    touches(container, 'touchmove', at(0, 0), at(150, 0))
    expect(sizes).toEqual([])
    handle.dispose()
  })

  it('ignores the finger left after a pinch, and does not flick or scroll with it', () => {
    const scroll = vi.spyOn(Terminal.prototype, 'scrollLines')
    const { container, handle, seen } = flicks()
    touches(container, 'touchstart', at(0, 100))
    touches(container, 'touchstart', at(0, 100), at(100, 100))
    touches(container, 'touchend', at(0, 100))
    vi.advanceTimersByTime(400)
    touches(container, 'touchmove', at(0, 0))
    touches(container, 'touchend')
    expect(scroll).not.toHaveBeenCalled()
    expect(seen).toEqual([])
    touches(container, 'touchstart', at(100, 100))
    vi.advanceTimersByTime(100)
    touches(container, 'touchmove', at(100, 20))
    touches(container, 'touchend')
    expect(seen).toEqual(['up'])
    handle.dispose()
  })

  it('scrolls by rows that grow with the font', () => {
    const scroll = vi.spyOn(Terminal.prototype, 'scrollLines')
    const { container, handle } = setup()
    handle.setFontSize(22)
    touches(container, 'touchstart', at(0, 200))
    vi.advanceTimersByTime(400)
    touches(container, 'touchmove', at(0, 200 - 27 * 2))
    expect(scroll).toHaveBeenLastCalledWith(2)
    handle.dispose()
  })
})
