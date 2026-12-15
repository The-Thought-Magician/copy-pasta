import { describe, expect, it } from 'vitest'
import {
  AGENT_CHANNEL,
  connChannel,
  decodeToAgent,
  decodeToConn,
  encodeToAgent,
  encodeToConn,
} from './bus.ts'
import { utf8 } from './bytes.ts'
import { ProtocolError } from './errors.ts'
import { MAX_FRAME } from './limits.ts'

const conn = new Uint8Array(16).map((_, i) => i + 1)

describe('channel names', () => {
  it('uses fixed names with the connection id in hex', () => {
    expect(AGENT_CHANNEL).toBe('cp:agent')
    expect(connChannel(conn)).toBe('cp:conn:0102030405060708090a0b0c0d0e0f10')
  })

  it('rejects a connection id that is not 16 bytes', () => {
    expect(() => connChannel(new Uint8Array(15))).toThrow(ProtocolError)
    expect(() => connChannel(new Uint8Array(17))).toThrow(ProtocolError)
  })
})

describe('relay to agent', () => {
  it('packs open as event 0, conn, then the sub', () => {
    const bytes = encodeToAgent({ event: 'open', conn, sub: 'device:abc' })
    expect(bytes).toEqual(new Uint8Array([0, ...conn, ...utf8('device:abc')]))
    expect(decodeToAgent(bytes)).toEqual({ event: 'open', conn, sub: 'device:abc' })
  })

  it('packs data as event 1, conn, then the body', () => {
    const data = new Uint8Array([9, 8, 7])
    const bytes = encodeToAgent({ event: 'data', conn, data })
    expect(bytes).toEqual(new Uint8Array([1, ...conn, 9, 8, 7]))
    expect(decodeToAgent(bytes)).toEqual({ event: 'data', conn, data })
  })

  it('packs close as event 2 and conn only', () => {
    const bytes = encodeToAgent({ event: 'close', conn })
    expect(bytes).toEqual(new Uint8Array([2, ...conn]))
    expect(decodeToAgent(bytes)).toEqual({ event: 'close', conn })
  })

  it('accepts empty and 300 KiB data and rejects one byte more', () => {
    expect(decodeToAgent(new Uint8Array([1, ...conn]))).toEqual({
      event: 'data',
      conn,
      data: new Uint8Array(0),
    })
    const edge = new Uint8Array(17 + MAX_FRAME)
    edge[0] = 1
    expect(decodeToAgent(edge)).toMatchObject({ event: 'data' })
    const over = new Uint8Array(17 + MAX_FRAME + 1)
    over[0] = 1
    expect(() => decodeToAgent(over)).toThrow(ProtocolError)
    expect(() => encodeToAgent({ event: 'data', conn, data: new Uint8Array(MAX_FRAME + 1) })).toThrow(
      ProtocolError,
    )
  })

  it.each([
    ['empty', new Uint8Array(0)],
    ['short conn', new Uint8Array([1, 1, 2, 3])],
    ['conn missing byte', new Uint8Array(16)],
    ['unknown event', new Uint8Array([3, ...conn])],
    ['close with a body', new Uint8Array([2, ...conn, 0])],
    ['open without a sub', new Uint8Array([0, ...conn])],
    ['open with a bad sub', new Uint8Array([0, ...conn, ...utf8('admin:x')])],
    ['open with invalid utf-8', new Uint8Array([0, ...conn, 0xff])],
  ])('throws ProtocolError for %s', (_name, bytes) => {
    expect(() => decodeToAgent(bytes)).toThrow(ProtocolError)
  })

  it('refuses to encode a bad conn or sub', () => {
    expect(() => encodeToAgent({ event: 'close', conn: new Uint8Array(3) })).toThrow(ProtocolError)
    expect(() => encodeToAgent({ event: 'open', conn, sub: 'nope' })).toThrow(ProtocolError)
  })
})

describe('agent to relay', () => {
  it('packs data as event 1 then the body', () => {
    const data = new Uint8Array([5, 6])
    const bytes = encodeToConn({ event: 'data', data })
    expect(bytes).toEqual(new Uint8Array([1, 5, 6]))
    expect(decodeToConn(bytes)).toEqual({ event: 'data', data })
  })

  it('packs close as event 2 alone', () => {
    expect(encodeToConn({ event: 'close' })).toEqual(new Uint8Array([2]))
    expect(decodeToConn(new Uint8Array([2]))).toEqual({ event: 'close' })
  })

  it('accepts 300 KiB data and rejects one byte more', () => {
    const edge = new Uint8Array(1 + MAX_FRAME)
    edge[0] = 1
    expect(decodeToConn(edge)).toMatchObject({ event: 'data' })
    const over = new Uint8Array(2 + MAX_FRAME)
    over[0] = 1
    expect(() => decodeToConn(over)).toThrow(ProtocolError)
    expect(() => encodeToConn({ event: 'data', data: new Uint8Array(MAX_FRAME + 1) })).toThrow(
      ProtocolError,
    )
  })

  it.each([
    ['empty', new Uint8Array(0)],
    ['open event', new Uint8Array([0, 1])],
    ['unknown event', new Uint8Array([9])],
    ['close with a body', new Uint8Array([2, 1])],
  ])('throws ProtocolError for %s', (_name, bytes) => {
    expect(() => decodeToConn(bytes)).toThrow(ProtocolError)
  })
})
