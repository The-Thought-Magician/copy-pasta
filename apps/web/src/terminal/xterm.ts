import { FitAddon } from '@xterm/addon-fit'
import { type ILinkHandler, Terminal } from '@xterm/xterm'
import { type Composer, watchComposition } from './composition.ts'
import {
  clampFont,
  DEFAULT_FONT,
  type Direction,
  flick,
  mayScroll,
  type Point,
  pinchFont,
  rowHeight,
  spread,
} from './gestures.ts'
import { type Cell, cellAt, span } from './select.ts'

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
  setSelecting(on: boolean): void
  selection(): string
  screen(): string
  // The text of one row as drawn, for when the laptop cannot give the whole line.
  row(row: number): string
  // A quick tap with no drag in select mode, with the row it landed on.
  onTap(listener: (row: number) => void): () => void
  clearSelection(): void
  fontSize(): number
  setFontSize(size: number): void
  // Two fingers changed the font size; the listener gets the new size.
  onPinch(listener: (size: number) => void): () => void
  // A quick stroke of one finger, with the direction it went.
  onFlick(listener: (direction: Direction) => void): () => void
  dispose(): void
}

export type CreateTerminal = (container: HTMLElement) => TerminalHandle

const OSC_CLIPBOARD = 52
// tmux scrolls three rows for each wheel step, so a step per three rows of finger travel tracks the finger.
const ROWS_PER_STEP = 3

export const linkHandler: ILinkHandler = {
  activate() {},
  allowNonHttpProtocols: false,
}

export const createXterm: CreateTerminal = (container) => {
  const term = new Terminal({
    cursorBlink: true,
    fontSize: DEFAULT_FONT,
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
  // A finger cannot drag a selection the way a mouse does, so select mode turns a drag into one.
  let selecting = false
  let anchor: Cell | undefined
  // A finger that stays in the cell it went down on is a tap, not a drag.
  let dragged = false
  const tapListeners = new Set<(row: number) => void>()
  const pinchListeners = new Set<(size: number) => void>()
  const flickListeners = new Set<(direction: Direction) => void>()
  // xterm.js does not scroll on touch, so a finger's travel is turned into rows by hand.
  let font = DEFAULT_FONT
  const rowPx = () => rowHeight(font)
  let track: { from: Point; last: Point; scrolling: boolean } | undefined
  // Two fingers came down: until every finger is up, nothing else is a drag or a flick.
  let pinch: { size: number; apart: number } | undefined
  const pointOf = (touch: { clientX: number; clientY: number }): Point => ({
    x: touch.clientX,
    y: touch.clientY,
    t: Date.now(),
  })
  const screenBox = () => {
    const screen = term.element?.querySelector('.xterm-screen')
    const box = screen?.getBoundingClientRect()
    if (!box) return undefined
    return { left: box.left, top: box.top, width: box.width, height: box.height }
  }
  const cellOf = (touch: { clientX: number; clientY: number }): Cell | undefined => {
    const box = screenBox()
    return box ? cellAt(box, term.cols, term.rows, touch.clientX, touch.clientY) : undefined
  }
  const selectTo = (focus: Cell) => {
    if (!anchor) return
    const { column, row, length } = span(anchor, focus, term.cols)
    term.select(column, term.buffer.active.viewportY + row, length)
  }
  container.addEventListener(
    'touchstart',
    (event) => {
      const touch = event.touches[0]
      const second = event.touches[1]
      if (touch && second) {
        track = undefined
        fingerY = undefined
        pinch = { size: font, apart: spread(touch, second) }
        return
      }
      if (selecting) {
        event.preventDefault()
        anchor = touch ? cellOf(touch) : undefined
        dragged = false
        if (anchor) selectTo(anchor)
        return
      }
      fingerY = touch?.clientY
      const from = touch ? pointOf(touch) : undefined
      track = from && { from, last: from, scrolling: false }
    },
    { passive: false },
  )
  container.addEventListener(
    'touchmove',
    (event) => {
      const touch = event.touches[0]
      const second = event.touches[1]
      if (pinch) {
        if (touch && second) {
          event.preventDefault()
          const size = pinchFont(pinch.size, pinch.apart, spread(touch, second))
          if (size !== font) {
            font = size
            term.options.fontSize = size
            for (const listener of [...pinchListeners]) listener(size)
          }
        }
        return
      }
      if (selecting) {
        event.preventDefault()
        const focus = touch ? cellOf(touch) : undefined
        if (focus && anchor && (focus.col !== anchor.col || focus.row !== anchor.row))
          dragged = true
        if (focus) selectTo(focus)
        return
      }
      if (fingerY === undefined || !touch || !track) return
      track.last = pointOf(touch)
      if (!mayScroll(track.from, track.last)) return
      track.scrolling = true
      if (term.modes.mouseTrackingMode === 'none') {
        const rows = Math.trunc((fingerY - touch.clientY) / rowPx())
        if (rows === 0) return
        fingerY -= rows * rowPx()
        term.scrollLines(rows)
        return
      }
      const stepPx = rowPx() * ROWS_PER_STEP
      const steps = Math.trunc((fingerY - touch.clientY) / stepPx)
      if (steps === 0) return
      fingerY -= steps * stepPx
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
    },
    { passive: false },
  )
  container.addEventListener('touchend', (event) => {
    if (event.touches.length > 0) return
    if (selecting && anchor && !dragged) {
      for (const listener of [...tapListeners]) listener(anchor.row)
    }
    const direction =
      track && !track.scrolling ? flick(track.from, { ...track.last, t: Date.now() }) : undefined
    if (direction) for (const listener of [...flickListeners]) listener(direction)
    anchor = undefined
    fingerY = undefined
    track = undefined
    pinch = undefined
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
    setSelecting(on) {
      selecting = on
      anchor = undefined
    },
    selection: () => term.getSelection(),
    // The rows on screen, with a wrapped line joined back into one so a long line stays one line.
    screen() {
      const buffer = term.buffer.active
      let text = ''
      for (let row = 0; row < term.rows; row += 1) {
        const line = buffer.getLine(buffer.viewportY + row)
        if (!line) continue
        const piece = line.translateToString(true)
        if (line.isWrapped) text += piece
        else text += (text.length > 0 ? '\n' : '') + piece
      }
      return text.replace(/\n+$/, '')
    },
    row(row) {
      const buffer = term.buffer.active
      return (
        buffer
          .getLine(buffer.viewportY + row)
          ?.translateToString(true)
          .trimEnd() ?? ''
      )
    },
    onTap(listener) {
      tapListeners.add(listener)
      return () => {
        tapListeners.delete(listener)
      }
    },
    clearSelection: () => term.clearSelection(),
    fontSize: () => font,
    setFontSize(size) {
      font = clampFont(size)
      term.options.fontSize = font
    },
    onPinch(listener) {
      pinchListeners.add(listener)
      return () => {
        pinchListeners.delete(listener)
      }
    },
    onFlick(listener) {
      flickListeners.add(listener)
      return () => {
        flickListeners.delete(listener)
      }
    },
    dispose() {
      composer.dispose()
      term.dispose()
    },
  }
}
