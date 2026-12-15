import { mkdir, rm, truncate, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_FILE_SIZE, sha256 } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { scratchDir } from '../test/scratch.ts'
import { openSource } from './outbox.ts'

async function fileWith(content: string, name = 'notes.txt'): Promise<string> {
  const dir = await scratchDir()
  const path = join(dir, name)
  await writeFile(path, content)
  return path
}

describe('openSource', () => {
  it('describes the file and hashes it', async () => {
    const path = await fileWith('hello world')
    const { source, close } = await openSource(path)
    expect(source.name).toBe('notes.txt')
    expect(source.size).toBe(11)
    expect(source.id).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(source.sha256).toEqual(await sha256(new TextEncoder().encode('hello world')))
    await close()
  })

  it('reads ranges', async () => {
    const path = await fileWith('0123456789')
    const { source, close } = await openSource(path)
    expect(new TextDecoder().decode(await source.read(2, 4))).toBe('2345')
    expect(new TextDecoder().decode(await source.read(8, 4))).toBe('89')
    await close()
  })

  it('hashes an empty file', async () => {
    const { source, close } = await openSource(await fileWith(''))
    expect(source.size).toBe(0)
    expect(source.sha256).toEqual(await sha256(new Uint8Array(0)))
    await close()
  })

  it('gives each file a new id', async () => {
    const path = await fileWith('x')
    const first = await openSource(path)
    const second = await openSource(path)
    expect(first.source.id).not.toBe(second.source.id)
    await first.close()
    await second.close()
  })

  it('notices when the file changed after it was opened', async () => {
    const path = await fileWith('same size')
    const opened = await openSource(path)
    expect(await opened.unchanged()).toBe(true)
    await writeFile(path, 'other one')
    await utimes(path, new Date(1_000), new Date(1_000))
    expect(await opened.unchanged()).toBe(false)
    await opened.close()
  })

  it('notices a longer file, a replaced file and a missing file', async () => {
    const path = await fileWith('abc')
    const grown = await openSource(path)
    await writeFile(path, 'abcd')
    expect(await grown.unchanged()).toBe(false)
    await grown.close()
    const replaced = await openSource(path)
    await rm(path)
    await writeFile(path, 'abcd')
    expect(await replaced.unchanged()).toBe(false)
    await rm(path)
    expect(await replaced.unchanged()).toBe(false)
    await replaced.close()
  })

  it('refuses a directory', async () => {
    const dir = await scratchDir()
    await mkdir(join(dir, 'sub'))
    await expect(openSource(join(dir, 'sub'))).rejects.toThrow('not a regular file')
  })

  it('refuses a file over the size limit without reading it', async () => {
    const path = await fileWith('')
    await truncate(path, MAX_FILE_SIZE + 1)
    await expect(openSource(path)).rejects.toThrow('file is larger than 100 MiB')
  })

  it('accepts a file of exactly the size limit', async () => {
    const path = await fileWith('')
    await truncate(path, MAX_FILE_SIZE)
    const { source, close } = await openSource(path)
    expect(source.size).toBe(MAX_FILE_SIZE)
    await close()
  })

  it('fails for a missing file', async () => {
    const dir = await scratchDir()
    await expect(openSource(join(dir, 'nope'))).rejects.toThrow('ENOENT')
  })
})
