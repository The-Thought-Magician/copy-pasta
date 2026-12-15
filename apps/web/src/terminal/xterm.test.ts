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
