import { sha256 } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { createSink } from './sink.ts'

const bytes = (...values: number[]) => new Uint8Array(values)
const joined = (parts: Uint8Array[]) => [...parts.flatMap((part) => [...part])]

describe('createSink', () => {
  it('starts empty and appends in order', async () => {
    const sink = createSink()
    expect(sink.held()).toBe(0)
    await sink.write(0, bytes(1, 2))
    await sink.write(2, bytes(3))
    expect(sink.held()).toBe(3)
    expect(joined(sink.chunks())).toEqual([1, 2, 3])
  })

  it('copies what it is given', async () => {
    const sink = createSink()
    const data = bytes(1, 2)
    await sink.write(0, data)
    data[0] = 9
    expect(joined(sink.chunks())).toEqual([1, 2])
  })

  it('replaces data at or past the offset instead of appending a duplicate', async () => {
    const sink = createSink()
    await sink.write(0, bytes(1, 2))
    await sink.write(2, bytes(3, 4))
    await sink.write(2, bytes(3, 4))
    expect(sink.held()).toBe(4)
    expect(joined(sink.chunks())).toEqual([1, 2, 3, 4])
  })

  it('cuts a stored piece that straddles the offset', async () => {
    const sink = createSink()
    await sink.write(0, bytes(1, 2, 3, 4))
    await sink.write(2, bytes(9))
    expect(sink.held()).toBe(3)
    expect(joined(sink.chunks())).toEqual([1, 2, 9])
  })

  it('can restart from zero', async () => {
    const sink = createSink()
    await sink.write(0, bytes(1, 2))
    await sink.write(0, bytes(5))
    expect(joined(sink.chunks())).toEqual([5])
  })

  it('refuses a gap', async () => {
    const sink = createSink()
    await sink.write(0, bytes(1))
    await expect(sink.write(5, bytes(2))).rejects.toThrow('gap')
    expect(sink.held()).toBe(1)
  })

  it('hashes what it holds', async () => {
    const sink = createSink()
    await sink.write(0, bytes(1, 2))
    await sink.write(2, bytes(3))
    expect(await sink.hash()).toEqual(await sha256(bytes(1, 2, 3)))
  })
})
