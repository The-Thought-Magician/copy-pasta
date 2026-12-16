import { FitAddon } from '@xterm/addon-fit'
import { type ILinkHandler, Terminal } from '@xterm/xterm'
import { type Composer, watchComposition } from './composition.ts'

export type TerminalHandle = {
  write(data: string): Promise<void>
  type(data: string): void
  paste(text: string): void
  markScrolled(): void
  takeScrolled(): boolean
  fit(): { cols: number; rows: number }
  onData(listener: (data: string) => void): () => void
  takeNext(on: boolean): void
  settle(): void
  focus(): void
  dispose(): void
}

export type CreateTerminal = (container: HTMLElement) => TerminalHandle

const OSC_CLIPBOARD = 52
// xterm.js does not scroll on touch, and a row is about this tall at the 14 px font.
const ROW_PX = 17
// tmux scrolls three rows for each wheel step, so a step per three rows of finger travel tracks the finger.
const STEP_PX = ROW_PX * 3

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
  const { textarea } = term
  if (!textarea) throw new Error('xterm opened without an input element')
  // xterm already sets autocorrect, autocapitalize and spellcheck; autocomplete is the one it leaves out.
  textarea.setAttribute('autocomplete', 'off')
  const composer: Composer = watchComposition(container, textarea, (text) => term.input(text))
  let fingerY: number | undefined
  // tmux may hold the shell in copy mode after a swipe; the next input has to leave it first.
  let scrolled = false
  container.addEventListener('touchstart', (event) => {
    fingerY = event.touches[0]?.clientY
  })
  container.addEventListener('touchmove', (event) => {
    const touch = event.touches[0]
    if (fingerY === undefined || !touch) return
    if (term.modes.mouseTrackingMode === 'none') {
      const rows = Math.trunc((fingerY - touch.clientY) / ROW_PX)
      if (rows === 0) return
      fingerY -= rows * ROW_PX
      term.scrollLines(rows)
      return
    }
    const steps = Math.trunc((fingerY - touch.clientY) / STEP_PX)
    if (steps === 0) return
    fingerY -= steps * STEP_PX
    scrolled = true
    for (let step = 0; step < Math.abs(steps); step += 1) {
      for (const screen of container.getElementsByClassName('xterm')) {
        // xterm drops a report whose position is outside its rows, and a finger can be anywhere on the pane.
        const box = screen.getBoundingClientRect()
        screen.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY: Math.sign(steps),
            deltaMode: WheelEvent.DOM_DELTA_LINE,
            clientX: box.left + box.width / 2,
            clientY: box.top + box.height / 2,
            bubbles: true,
            cancelable: true,
          }),
        )
      }
    }
  })
  container.addEventListener('touchend', () => {
    fingerY = undefined
  })
  return {
    write: (data) => new Promise((resolve) => term.write(data, resolve)),
    type: (data) => term.input(data),
    paste: (text) => term.paste(text),
    markScrolled() {
      scrolled = true
    },
    takeScrolled() {
      const was = scrolled
      scrolled = false
      return was
    },
    fit() {
      fitAddon.fit()
      return { cols: term.cols, rows: term.rows }
    },
    onData(listener) {
      const subscription = term.onData(listener)
      return () => subscription.dispose()
    },
    takeNext: (on) => composer.takeNext(on),
    settle: () => composer.settle(),
    focus: () => term.focus(),
    dispose: () => term.dispose(),
  }
}
