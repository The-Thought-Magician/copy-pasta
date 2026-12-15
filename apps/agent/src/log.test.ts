import { describe, expect, it } from 'vitest'
import { errorCode, makeLogger } from './log.ts'

function capture() {
  const lines: string[] = []
  return { lines, log: makeLogger((line) => lines.push(line)) }
}

describe('makeLogger', () => {
  it('writes the event alone', () => {
    const { lines, log } = capture()
    log('start')
    expect(lines).toEqual(['start'])
  })

  it('writes plain values as they are', () => {
    const { lines, log } = capture()
    log('unlock', { device: 'Pixel_7', ok: true, count: 3 })
    expect(lines).toEqual(['unlock device=Pixel_7 ok=true count=3'])
  })

  it('quotes values that hold spaces, quotes or control characters', () => {
    const { lines, log } = capture()
    log('pair', { name: 'My phone', odd: 'a"b\nc', empty: '' })
    expect(lines).toEqual(['pair name="My phone" odd="a\\"b\\nc" empty=""'])
  })
})

describe('errorCode', () => {
  it('uses the code of a system error', () => {
    expect(errorCode(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBe('ECONNREFUSED')
  })

  it('uses the name of an error without a code and never its message', () => {
    expect(errorCode(new TypeError('secret redis://user:pw@host'))).toBe('TypeError')
  })

  it('names a thrown value that is not an error', () => {
    expect(errorCode('oops')).toBe('unknown')
  })
})
