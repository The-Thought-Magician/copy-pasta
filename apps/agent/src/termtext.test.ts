import { MAX_TEXT } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { captured, lineAt, newestText, TEXT_LINES } from './termtext.ts'

describe('captured', () => {
  it('splits output into lines and drops the empty piece after the last newline', () => {
    expect(captured('a\n\nb\n')).toEqual(['a', '', 'b'])
    expect(captured('a\nb')).toEqual(['a', 'b'])
    expect(captured('')).toEqual([])
  })
})

describe('newestText', () => {
  it('joins lines, trims the end of each and drops blank lines at the end', () => {
    expect(newestText(['a  ', '', 'b\t', '   ', ''])).toBe('a\n\nb')
  })

  it('keeps blank lines in the middle and at the start', () => {
    expect(newestText(['', 'a'])).toBe('\na')
  })

  it('is empty when every line is blank', () => {
    expect(newestText(['', '  '])).toBe('')
    expect(newestText([])).toBe('')
  })

  it('keeps only the newest 500 lines', () => {
    const lines = Array.from({ length: 501 }, (_, n) => `line ${n}`)
    const text = newestText(lines) ?? ''
    expect(text.split('\n')).toHaveLength(TEXT_LINES)
    expect(text.startsWith('line 1\n')).toBe(true)
    expect(text.endsWith('line 500')).toBe(true)
  })

  it('keeps the newest whole lines that fit in 64 KiB', () => {
    const lines = ['old', 'a'.repeat(MAX_TEXT - 10), 'b'.repeat(20), 'new']
    const text = newestText(lines) ?? ''
    expect(text).toBe(`${'b'.repeat(20)}\nnew`)
    const first = ['x'.repeat(MAX_TEXT - 4), 'new']
    expect(newestText(first)).toBe(`${'x'.repeat(MAX_TEXT - 4)}\nnew`)
    expect(newestText(['x'.repeat(MAX_TEXT - 3), 'new'])).toBe('new')
  })

  it('counts the escaped size, as the message does', () => {
    const bell = '\u0007'.repeat(30_000)
    expect(newestText([bell, bell, 'new'])).toBe(`${bell}\nnew`)
    expect(newestText([bell.repeat(2), 'new'])).toBe('new')
  })

  it('gives up when the last line alone is too large', () => {
    expect(newestText(['a', 'z'.repeat(MAX_TEXT + 1)])).toBeUndefined()
  })
})

describe('lineAt', () => {
  const rows = ['aaaa', 'bbbb', 'cc  ', 'dddd', 'ee  ', '    ', 'f   ']
  const joined = ['aaaabbbbcc', 'ddddee', '', 'f']

  it('finds the line that covers a row, whichever of its rows it is', () => {
    expect([0, 1, 2].map((row) => lineAt(joined, rows, row))).toEqual([
      'aaaabbbbcc',
      'aaaabbbbcc',
      'aaaabbbbcc',
    ])
    expect(lineAt(joined, rows, 3)).toBe('ddddee')
    expect(lineAt(joined, rows, 4)).toBe('ddddee')
    expect(lineAt(joined, rows, 5)).toBe('')
    expect(lineAt(joined, rows, 6)).toBe('f')
  })

  it('does not take a full row for the end of a line that goes on', () => {
    expect(lineAt(['abcdef', 'x'], ['abcd', 'ef  ', 'x   '], 2)).toBe('x')
    expect(lineAt(['abcd', 'x'], ['abcd', 'x   '], 1)).toBe('x')
  })

  it('keeps spaces inside a line, even at a wrap, and trims the end', () => {
    expect(lineAt(['ab  cd  '], ['ab  ', 'cd  '], 0)).toBe('ab  cd')
  })

  it('gives up when the rows do not make the lines', () => {
    expect(lineAt(['abc'], ['xyz '], 0)).toBeUndefined()
    expect(lineAt(['abcdefgh'], ['abcd'], 0)).toBeUndefined()
    expect(lineAt(['a'], ['a   '], 3)).toBeUndefined()
    expect(lineAt([], [], 0)).toBeUndefined()
  })
})
