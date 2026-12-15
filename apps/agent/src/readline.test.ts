import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { readLine } from './readline.ts'

describe('readLine', () => {
  it('returns the first line that is typed', async () => {
    const input = new PassThrough()
    const line = readLine(input)
    input.write('y\nignored\n')
    expect(await line).toBe('y')
  })

  it('returns the line when the input ends right after it', async () => {
    const input = new PassThrough()
    input.end('yes\n')
    expect(await readLine(input)).toBe('yes')
  })

  it('returns undefined when the input ends without a line', async () => {
    const input = new PassThrough()
    const line = readLine(input)
    input.end()
    expect(await line).toBeUndefined()
  })
})
