import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scratchDir } from '../test/scratch.ts'
import { memoryOwner, openOwner } from './owner.ts'

describe('owner file', () => {
  it('has no owner until one is set', async () => {
    const owner = await openOwner(await scratchDir())
    expect(owner.get()).toBeUndefined()
  })

  it('keeps the owner across a restart', async () => {
    const dir = await scratchDir()
    await (await openOwner(dir)).set('dev-2')
    expect((await openOwner(dir)).get()).toBe('dev-2')
  })

  it('refuses a file that is not valid', async () => {
    const dir = await scratchDir()
    await writeFile(join(dir, 'owner.json'), '{"owner":5}', { mode: 0o600 })
    await expect(openOwner(dir)).rejects.toThrow('owner.json is invalid')
  })
})

describe('owner in memory', () => {
  it('holds the owner', async () => {
    const owner = memoryOwner()
    expect(owner.get()).toBeUndefined()
    await owner.set('a')
    expect(owner.get()).toBe('a')
  })
})
