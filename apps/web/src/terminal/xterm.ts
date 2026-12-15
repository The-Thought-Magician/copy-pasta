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
