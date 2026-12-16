import { describe, expect, it } from 'vitest'
import { applyModifiers, isTerminalReport, KEY_ROW, LEAVE_SCROLLBACK, splitInput } from './keys.ts'

// encodeURIComponent throws on a lone surrogate.
function wellFormed(text: string): boolean {
  try {
    encodeURIComponent(text)
    return true
  } catch {
    return false
  }
}

const NONE = { ctrl: false, alt: false, shift: false }
const CTRL = { ...NONE, ctrl: true }
const ALT = { ...NONE, alt: true }
const SHIFT = { ...NONE, shift: true }

describe('applyModifiers', () => {
  it.each([
    ['c', '\u0003'],
    ['C', '\u0003'],
    ['a', '\u0001'],
    ['z', '\u001a'],
    ['[', '\u001b'],
    ['\\', '\u001c'],
    [']', '\u001d'],
    ['^', '\u001e'],
    ['_', '\u001f'],
    ['@', '\u0000'],
    [' ', '\u0000'],
  ])('Ctrl turns %j into a control code', (input, expected) => {
    expect(applyModifiers(input, CTRL)).toBe(expected)
  })

  it.each(['1', '-', 'é', 'ab', '\r'])('Ctrl leaves %j alone', (input) => {
    expect(applyModifiers(input, CTRL)).toBe(input)
  })

  it.each([
    ['x', '\u001bx'],
    ['\r', '\u001b\r'],
  ])('Alt puts ESC before %j', (input, expected) => {
    expect(applyModifiers(input, ALT)).toBe(expected)
  })

  it('Shift makes a lowercase letter uppercase and leaves other characters', () => {
    expect(applyModifiers('a', SHIFT)).toBe('A')
    expect(applyModifiers('1', SHIFT)).toBe('1')
    expect(applyModifiers('A', SHIFT)).toBe('A')
  })

  it('Shift with Tab sends the back-tab sequence', () => {
    expect(applyModifiers('\t', SHIFT)).toBe('\u001b[Z')
  })

  it.each([
    ['\u001b[A', CTRL, '\u001b[1;5A'],
    ['\u001b[D', SHIFT, '\u001b[1;2D'],
    ['\u001b[B', ALT, '\u001b[1;3B'],
    ['\u001b[C', { ctrl: true, alt: true, shift: true }, '\u001b[1;8C'],
    ['\u001bOA', CTRL, '\u001b[1;5A'],
    ['\u001bOD', ALT, '\u001b[1;3D'],
  ])('arrow %j with modifiers becomes %j', (input, modifiers, expected) => {
    expect(applyModifiers(input, modifiers)).toBe(expected)
  })

  it('leaves an arrow alone with no modifier', () => {
    expect(applyModifiers('\u001b[A', NONE)).toBe('\u001b[A')
    expect(applyModifiers('\u001bOA', NONE)).toBe('\u001bOA')
  })

  it('leaves text that is not one key alone, whatever the modifiers', () => {
    expect(applyModifiers('ls -la', CTRL)).toBe('ls -la')
    expect(applyModifiers('ls -la', { ctrl: true, alt: true, shift: true })).toBe('ls -la')
    expect(applyModifiers('hello', SHIFT)).toBe('hello')
  })

  it('leaves mouse reports alone under a modifier', () => {
    expect(applyModifiers('\u001b[<64;10;5M', CTRL)).toBe('\u001b[<64;10;5M')
    expect(applyModifiers('\u001b[<64;10;5M', ALT)).toBe('\u001b[<64;10;5M')
  })

  it('leaves input alone with no modifier', () => {
    expect(applyModifiers('c', NONE)).toBe('c')
    expect(applyModifiers('\t', NONE)).toBe('\t')
  })
})

describe('KEY_ROW', () => {
  it('has the keys a phone keyboard lacks, in order', () => {
    expect(KEY_ROW.map((key) => key.label)).toEqual([
      'Esc',
      'Tab',
      'Enter',
      '←',
      '↓',
      '↑',
      '→',
      '/',
      '|',
    ])
  })

  it('sends the usual sequences', () => {
    const bySend = Object.fromEntries(KEY_ROW.map((key) => [key.name, key.send]))
    expect(bySend).toMatchObject({
      Esc: '\u001b',
      Tab: '\t',
      Up: '\u001b[A',
      Down: '\u001b[B',
      Enter: '\r',
      Right: '\u001b[C',
      Left: '\u001b[D',
      Pipe: '|',
      Slash: '/',
    })
  })
})

describe('splitInput', () => {
  const size = (text: string) => new TextEncoder().encode(text).length

  it('leaves short input whole', () => {
    expect(splitInput('ls\r')).toEqual(['ls\r'])
    expect(splitInput('')).toEqual([])
  })

  it('cuts long input into pieces under the limit that join back to the original', () => {
    const text = 'a'.repeat(70_000)
    const pieces = splitInput(text)
    expect(pieces.map(size)).toEqual([32_768, 32_768, 4_464])
    expect(pieces.join('')).toBe(text)
  })

  it('never cuts a surrogate pair, and counts bytes rather than characters', () => {
    const text = '\u{1F600}'.repeat(20_000) + 'é'.repeat(20_000) + '\u20ac'.repeat(20_000)
    const pieces = splitInput(text)
    expect(pieces.join('')).toBe(text)
    for (const piece of pieces) {
      expect(size(piece)).toBeLessThanOrEqual(32_768)
      expect(wellFormed(piece)).toBe(true)
    }
    expect(pieces.length).toBeGreaterThan(3)
  })

  it('keeps a lone surrogate in one piece', () => {
    expect(splitInput('a\ud800b')).toEqual(['a\ud800b'])
  })
})

describe('a report from xterm under a modifier', () => {
  it.each(['\u001b[I', '\u001b[?1;2c', '\u001b[12;40R'])('leaves %j alone', (data) => {
    expect(applyModifiers(data, { ctrl: true, alt: true, shift: true })).toBe(data)
  })

  it('still counts an arrow as a key', () => {
    expect(applyModifiers('\u001b[A', CTRL)).toBe('\u001b[1;5A')
  })
})

describe('isTerminalReport', () => {
  it.each([
    '\u001b[<64;10;5M',
    '\u001b[<0;3;4m',
    '\u001b[M`!!',
    '\u001b[I',
    '\u001b[O',
    '\u001b[?1;2c',
    '\u001b[>0;276;0c',
    '\u001b[12;40R',
    '\u001b[?12;40R',
    '\u001b[0n',
  ])('recognises %j', (data) => {
    expect(isTerminalReport(data)).toBe(true)
  })

  it.each([
    'a',
    '\u001b[A',
    '\u001bOA',
    '\u001b[I1',
    '\u001b[Z',
    '\u001b[<64;10;5Mx',
    LEAVE_SCROLLBACK,
  ])('does not take %j for one', (data) => {
    expect(isTerminalReport(data)).toBe(false)
  })
})
