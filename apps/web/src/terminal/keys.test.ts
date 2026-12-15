import { describe, expect, it } from 'vitest'
import { applyCtrl, isMouseReport, KEY_ROW, LEAVE_SCROLLBACK, splitInput } from './keys.ts'

// encodeURIComponent throws on a lone surrogate.
function wellFormed(text: string): boolean {
  try {
    encodeURIComponent(text)
    return true
  } catch {
    return false
  }
}

describe('applyCtrl', () => {
  it.each([
    ['c', '\u0003'],
    ['C', '\u0003'],
    ['a', '\u0001'],
    ['z', '\u001a'],
    ['[', '\u001b'],
    ['\\', '\u001c'],
    [']', '\u001d'],
    ['@', '\u0000'],
  ])('turns %j into a control code', (input, expected) => {
    expect(applyCtrl(input)).toBe(expected)
  })

  it.each(['1', '-', ' ', 'é', 'ab', '', '\u001b[A'])('leaves %j alone', (input) => {
    expect(applyCtrl(input)).toBe(input)
  })
})

describe('KEY_ROW', () => {
  it('has the keys a phone keyboard lacks, in order', () => {
    expect(KEY_ROW.map((key) => key.label)).toEqual([
      'Esc',
      'Tab',
      '↑',
      '↓',
      '←',
      '→',
      '|',
      '/',
      '~',
      '-',
    ])
  })

  it('sends the usual sequences', () => {
    const bySend = Object.fromEntries(KEY_ROW.map((key) => [key.name, key.send]))
    expect(bySend).toMatchObject({
      Esc: '\u001b',
      Tab: '\t',
      Up: '\u001b[A',
      Down: '\u001b[B',
      Right: '\u001b[C',
      Left: '\u001b[D',
      Pipe: '|',
      Slash: '/',
      Tilde: '~',
      Dash: '-',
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

describe('isMouseReport', () => {
  it.each(['\u001b[<64;10;5M', '\u001b[<0;3;4m', '\u001b[M`!!'])('recognises %j', (data) => {
    expect(isMouseReport(data)).toBe(true)
  })

  it.each(['a', '\u001b[A', '\u001b[<64;10;5Mx', LEAVE_SCROLLBACK])(
    'does not take %j for one',
    (data) => {
      expect(isMouseReport(data)).toBe(false)
    },
  )
})
