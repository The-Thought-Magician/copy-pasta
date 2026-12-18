import { describe, expect, it } from 'vitest'
import {
  bytesEqual,
  concat,
  fromBase64Url,
  fromUtf8,
  laptopTag,
  lengthPrefixed,
  randomBytes,
  randomId,
  sha256,
  toBase64Url,
  toHex,
  utf8,
} from './bytes.ts'
import { ProtocolError } from './errors.ts'

describe('base64url', () => {
  it('encodes known vectors without padding', () => {
    expect(toBase64Url(new Uint8Array([]))).toBe('')
    expect(toBase64Url(utf8('f'))).toBe('Zg')
    expect(toBase64Url(utf8('fo'))).toBe('Zm8')
    expect(toBase64Url(utf8('foo'))).toBe('Zm9v')
    expect(toBase64Url(new Uint8Array([0xfb, 0xff, 0xfe]))).toBe('-__-')
  })

  it('round-trips every length from 0 to 40', () => {
    for (let n = 0; n <= 40; n++) {
      const data = randomBytes(n)
      expect(fromBase64Url(toBase64Url(data))).toEqual(data)
    }
  })

  it('decodes known vectors', () => {
    expect(fromBase64Url('Zm9v')).toEqual(utf8('foo'))
    expect(fromBase64Url('Zg')).toEqual(utf8('f'))
    expect(fromBase64Url('-__-')).toEqual(new Uint8Array([0xfb, 0xff, 0xfe]))
  })

  it.each([
    ['padding', 'Zg=='],
    ['standard alphabet plus', 'Zm9+'],
    ['standard alphabet slash', 'Zm9/'],
    ['whitespace', 'Zm9v '],
    ['length 1 mod 4', 'Zm9vY'],
    ['non-canonical trailing bits (2 chars)', 'Zh'],
    ['non-canonical trailing bits (3 chars)', 'Zm9'],
    ['non-ascii', 'Zm9é'],
  ])('rejects %s', (_name, text) => {
    expect(() => fromBase64Url(text)).toThrow(ProtocolError)
  })
})

describe('utf8', () => {
  it('round-trips text', () => {
    expect(fromUtf8(utf8('héllo ✓'))).toBe('héllo ✓')
    expect(utf8('é')).toEqual(new Uint8Array([0xc3, 0xa9]))
  })

  it('rejects invalid UTF-8', () => {
    expect(() => fromUtf8(new Uint8Array([0xff, 0xfe]))).toThrow(ProtocolError)
  })
})

describe('concat and lengthPrefixed', () => {
  it('joins parts', () => {
    expect(concat(new Uint8Array([1]), new Uint8Array([]), new Uint8Array([2, 3]))).toEqual(
      new Uint8Array([1, 2, 3]),
    )
    expect(concat()).toEqual(new Uint8Array([]))
  })

  it('prefixes each field with a 4-byte big-endian length', () => {
    expect(lengthPrefixed(new Uint8Array([9, 8]), new Uint8Array([]))).toEqual(
      new Uint8Array([0, 0, 0, 2, 9, 8, 0, 0, 0, 0]),
    )
  })

  it('keeps field boundaries unambiguous', () => {
    const a = lengthPrefixed(utf8('ab'), utf8('c'))
    const b = lengthPrefixed(utf8('a'), utf8('bc'))
    expect(bytesEqual(a, b)).toBe(false)
  })
})

describe('laptopTag', () => {
  it('is the first 8 hex digits of the SHA-256 of the key, and differs per key', async () => {
    const tag = await laptopTag(utf8('abc'))
    expect(tag).toBe('ba7816bf')
    expect(tag).toMatch(/^[0-9a-f]{8}$/)
    expect(await laptopTag(utf8('abd'))).not.toBe(tag)
  })
})

describe('helpers', () => {
  it('hashes with SHA-256', async () => {
    expect(toHex(await sha256(utf8('abc')))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })

  it('compares bytes by value and length', () => {
    expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true)
    expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false)
    expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1]))).toBe(false)
  })

  it('formats hex with leading zeros', () => {
    expect(toHex(new Uint8Array([0, 1, 0xab, 0xff]))).toBe('0001abff')
  })

  it('makes random bytes of the asked length that differ between calls', () => {
    expect(randomBytes(32)).toHaveLength(32)
    expect(randomBytes(0)).toHaveLength(0)
    expect(bytesEqual(randomBytes(32), randomBytes(32))).toBe(false)
  })

  it('makes 22-character ids that decode to 16 bytes', () => {
    const id = randomId()
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(fromBase64Url(id)).toHaveLength(16)
  })
})
