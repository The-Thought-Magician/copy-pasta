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
    function touch(container: HTMLElement, type: string, ...ys: number[]) {
      const event = new Event(type, { bubbles: true })
      Object.defineProperty(event, 'touches', { value: ys.map((clientY) => ({ clientY })) })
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
