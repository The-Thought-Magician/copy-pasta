import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { readHidden } from './prompt.ts'

function terminal() {
  const input = Object.assign(new PassThrough(), {
    raw: [] as boolean[],
    setRawMode(flag: boolean) {
      this.raw.push(flag)
      return this
    },
  })
  const shown: string[] = []
  return { input, shown, write: (text: string) => shown.push(text) }
}

describe('readHidden', () => {
  it('returns the typed line without showing it', async () => {
    const t = terminal()
    const line = readHidden(t.input, t.write)
    t.input.write('rediss://secret\r')
    expect(await line).toBe('rediss://secret')
    expect(t.shown.join('')).toBe('\n')
    expect(t.input.raw).toEqual([true, false])
  })

  it('takes a pasted chunk and ignores what follows the line end', async () => {
    const t = terminal()
    const line = readHidden(t.input, t.write)
    t.input.write('abc\ndef')
    expect(await line).toBe('abc')
  })

  it('joins a line typed over several chunks', async () => {
    const t = terminal()
    const line = readHidden(t.input, t.write)
    t.input.write('ab')
    t.input.write('cd\n')
    expect(await line).toBe('abcd')
  })

  it.each(['\x7f', '\b'])('deletes the last character on %j', async (key) => {
    const t = terminal()
    const line = readHidden(t.input, t.write)
    t.input.write(`abc${key}${key}x${key}${key}${key}y\n`)
    expect(await line).toBe('y')
  })

  it.each(['\x03', '\x04'])('gives up on %j', async (key) => {
    const t = terminal()
    const line = readHidden(t.input, t.write)
    t.input.write(`abc${key}`)
    expect(await line).toBeUndefined()
    expect(t.input.raw).toEqual([true, false])
  })

  it('gives up when the input ends', async () => {
    const t = terminal()
    const line = readHidden(t.input, t.write)
    t.input.end()
    expect(await line).toBeUndefined()
    expect(t.input.raw).toEqual([true, false])
  })
})
