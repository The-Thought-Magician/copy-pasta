import { describe, expect, it } from 'vitest'
import { applyCtrl, KEY_ROW } from './keys.ts'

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
