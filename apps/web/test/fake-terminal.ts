import type { Direction } from '../src/terminal/gestures.ts'
import type { CreateTerminal, TerminalHandle } from '../src/terminal/xterm.ts'
import type { Viewport } from '../src/viewport.ts'

export class FakeTerminal implements TerminalHandle {
  written: string[] = []
  listeners = new Set<(data: string) => void>()
  size = { cols: 80, rows: 24 }
  fits = 0
  focused = 0
  disposed = false

  pasted: string[] = []
  taking = false
  calls: string[] = []
  pending = ''
  scrolled = false
  selecting = false
  selected = ''
  screenText = ''
  cleared = 0
  rowTexts: string[] = []
  tapListeners = new Set<(row: number) => void>()

  markScrolled(): void {
    this.scrolled = true
  }

  takeScrolled(): boolean {
    const was = this.scrolled
    this.scrolled = false
    return was
  }

  paste(text: string): void {
    this.pasted.push(text)
    this.type(text)
  }

  async write(data: string): Promise<void> {
    this.written.push(data)
  }

  type(data: string): void {
    for (const listener of [...this.listeners]) listener(data)
  }

  fit(): { cols: number; rows: number } {
    this.fits += 1
    return { ...this.size }
  }

  onData(listener: (data: string) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  takeNext(on: boolean): void {
    this.taking = on
    this.calls.push(`take ${on}`)
  }

  settle(): void {
    this.calls.push('settle')
    const word = this.pending
    this.pending = ''
    if (word) this.type(word)
  }

  focus(): void {
    this.focused += 1
  }

  setSelecting(on: boolean): void {
    this.selecting = on
  }

  selection(): string {
    return this.selected
  }

  screen(): string {
    return this.screenText
  }

  row(row: number): string {
    return this.rowTexts[row] ?? ''
  }

  onTap(listener: (row: number) => void): () => void {
    this.tapListeners.add(listener)
    return () => {
      this.tapListeners.delete(listener)
    }
  }

  tap(row: number): void {
    for (const listener of [...this.tapListeners]) listener(row)
  }

  font = 14
  pinchListeners = new Set<(size: number) => void>()
  flickListeners = new Set<(direction: Direction) => void>()

  fontSize(): number {
    return this.font
  }

  setFontSize(size: number): void {
    this.font = size
  }

  onPinch(listener: (size: number) => void): () => void {
    this.pinchListeners.add(listener)
    return () => {
      this.pinchListeners.delete(listener)
    }
  }

  onFlick(listener: (direction: Direction) => void): () => void {
    this.flickListeners.add(listener)
    return () => {
      this.flickListeners.delete(listener)
    }
  }

  pinch(size: number): void {
    this.font = size
    for (const listener of [...this.pinchListeners]) listener(size)
  }

  flick(direction: Direction): void {
    for (const listener of [...this.flickListeners]) listener(direction)
  }

  clearSelection(): void {
    this.cleared += 1
    this.selected = ''
  }

  dispose(): void {
    this.disposed = true
  }
}

export function fakeTerminals() {
  const created: FakeTerminal[] = []
  const create: CreateTerminal = () => {
    const terminal = new FakeTerminal()
    created.push(terminal)
    return terminal
  }
  return {
    created,
    create,
    get last(): FakeTerminal {
      const terminal = created.at(-1)
      if (!terminal) throw new Error('no terminal')
      return terminal
    },
  }
}

export class FakeViewport implements Viewport {
  listeners = new Set<() => void>()
  value = 700

  height = (): number => this.value

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  change(height: number): void {
    this.value = height
    for (const listener of [...this.listeners]) listener()
  }
}
