import { describe, expect, it } from 'vitest'
import { utf8 } from './bytes.ts'
import { ProtocolError } from './errors.ts'
import { decodeFrame, encodeControlFrame, encodeDataFrame } from './frame.ts'
import { MAX_FRAME } from './limits.ts'

describe('control frames', () => {
  it('start with kind 0 and carry UTF-8 JSON', () => {
    const frame = encodeControlFrame({ t: 'hello', n: 'é' })
    expect(frame[0]).toBe(0)
    expect(frame.subarray(1)).toEqual(utf8('{"t":"hello","n":"é"}'))
  })

  it('round-trip', () => {
    expect(decodeFrame(encodeControlFrame({ a: [1, 2, { b: null }] }))).toEqual({
      kind: 0,
      value: { a: [1, 2, { b: null }] },
    })
  })

  it('accept a frame of exactly 300 KiB and reject one byte more', () => {
    const body = (n: number) => JSON.stringify('a'.repeat(n - 2))
    const edge = new Uint8Array(MAX_FRAME)
    edge.set(utf8(body(MAX_FRAME - 1)), 1)
    expect(decodeFrame(edge)).toEqual({ kind: 0, value: 'a'.repeat(MAX_FRAME - 3) })
    expect(() => encodeControlFrame('a'.repeat(MAX_FRAME - 2))).toThrow(ProtocolError)
    expect(encodeControlFrame('a'.repeat(MAX_FRAME - 3))).toHaveLength(MAX_FRAME)
  })

  it('reject invalid JSON and invalid UTF-8', () => {
    expect(() => decodeFrame(new Uint8Array([0, ...utf8('{nope')]))).toThrow(ProtocolError)
    expect(() => decodeFrame(new Uint8Array([0, 0xff, 0xfe]))).toThrow(ProtocolError)
    expect(() => decodeFrame(new Uint8Array([0]))).toThrow(ProtocolError)
  })
})

describe('data frames', () => {
  it('start with kind 1, an 8-byte big-endian counter, then the ciphertext', () => {
    const ct = new Uint8Array(16).fill(7)
    const frame = encodeDataFrame(0x0102030405060708n, ct)
    expect(frame.subarray(0, 9)).toEqual(new Uint8Array([1, 1, 2, 3, 4, 5, 6, 7, 8]))
    expect(frame.subarray(9)).toEqual(ct)
  })

  it('round-trip', () => {
    const ct = new Uint8Array(40).map((_, i) => i)
    expect(decodeFrame(encodeDataFrame(2n ** 64n - 1n, ct))).toEqual({
      kind: 1,
      counter: 2n ** 64n - 1n,
      ciphertext: ct,
    })
  })

  it('need at least a 16-byte tag after the counter', () => {
    expect(() => decodeFrame(new Uint8Array(1 + 8 + 15).fill(1))).toThrow(ProtocolError)
    const ok = new Uint8Array(1 + 8 + 16)
    ok[0] = 1
    expect(decodeFrame(ok)).toEqual({ kind: 1, counter: 0n, ciphertext: new Uint8Array(16) })
  })

  it('accept exactly 300 KiB and reject one byte more, before parsing', () => {
    const edge = new Uint8Array(MAX_FRAME)
    edge[0] = 1
    expect(decodeFrame(edge)).toMatchObject({ kind: 1, counter: 0n })
    const over = new Uint8Array(MAX_FRAME + 1)
    over[0] = 1
    expect(() => decodeFrame(over)).toThrow(ProtocolError)
    expect(() => encodeDataFrame(0n, new Uint8Array(MAX_FRAME - 8))).toThrow(ProtocolError)
    expect(encodeDataFrame(0n, new Uint8Array(MAX_FRAME - 9))).toHaveLength(MAX_FRAME)
  })

  it('reject a counter outside 0 to 2^64-1', () => {
    expect(() => encodeDataFrame(-1n, new Uint8Array(16))).toThrow(ProtocolError)
    expect(() => encodeDataFrame(2n ** 64n, new Uint8Array(16))).toThrow(ProtocolError)
  })
})

describe('decodeFrame', () => {
  it('rejects empty input and unknown kinds', () => {
    expect(() => decodeFrame(new Uint8Array(0))).toThrow(ProtocolError)
    expect(() => decodeFrame(new Uint8Array([2, 1, 2, 3]))).toThrow(ProtocolError)
    expect(() => decodeFrame(new Uint8Array([255]))).toThrow(ProtocolError)
  })

  it('does not echo frame content in errors', () => {
    try {
      decodeFrame(new Uint8Array([0, ...utf8('{"secret":"hunter2"')]))
      expect.unreachable()
    } catch (e) {
      expect((e as Error).message).not.toContain('hunter2')
    }
  })
})
