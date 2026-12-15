import { FitAddon } from '@xterm/addon-fit'
import { type ILinkHandler, Terminal } from '@xterm/xterm'

export type TerminalHandle = {
  write(data: string): Promise<void>
  type(data: string): void
  paste(text: string): void
  fit(): { cols: number; rows: number }
  onData(listener: (data: string) => void): () => void
  focus(): void
  dispose(): void
}

export type CreateTerminal = (container: HTMLElement) => TerminalHandle

const OSC_CLIPBOARD = 52
// xterm.js does not scroll on touch, and a row is about this tall at the 14 px font.
const ROW_PX = 17

export const linkHandler: ILinkHandler = {
  activate() {},
  allowNonHttpProtocols: false,
}

export const createXterm: CreateTerminal = (container) => {
  const term = new Terminal({
    cursorBlink: true,
    fontSize: 14,
    scrollback: 2000,
    linkHandler,
  })
  const fitAddon = new FitAddon()
  term.loadAddon(fitAddon)
  term.parser.registerOscHandler(OSC_CLIPBOARD, () => true)
  term.open(container)
  let fingerY: number | undefined
  container.addEventListener('touchstart', (event) => {
    fingerY = event.touches[0]?.clientY
  })
  container.addEventListener('touchmove', (event) => {
    const touch = event.touches[0]
    if (fingerY === undefined || !touch) return
    const rows = Math.trunc((fingerY - touch.clientY) / ROW_PX)
    if (rows === 0) return
    fingerY -= rows * ROW_PX
    term.scrollLines(rows)
  })
  container.addEventListener('touchend', () => {
    fingerY = undefined
  })
  return {
    write: (data) => new Promise((resolve) => term.write(data, resolve)),
    type: (data) => term.input(data),
    paste: (text) => term.paste(text),
    fit() {
      fitAddon.fit()
      return { cols: term.cols, rows: term.rows }
    },
    onData(listener) {
      const subscription = term.onData(listener)
      return () => subscription.dispose()
    },
    focus: () => term.focus(),
    dispose: () => term.dispose(),
  }
}
