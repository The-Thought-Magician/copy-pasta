import { stat, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { scratchDir } from '../test/scratch.ts'
import { run } from './run.ts'

const main = fileURLToPath(new URL('./main.ts', import.meta.url))

describe('the copypasta command', () => {
  it('is executable and starts with a node shebang', async () => {
    expect((await stat(main)).mode & 0o111).not.toBe(0)
    const first = (await import('node:fs/promises').then((fs) => fs.readFile(main, 'utf8'))).split(
      '\n',
    )[0]
    expect(first).toBe('#!/usr/bin/env node')
  })

  it('runs through a symlink with another name, as an installed bin does', async () => {
    const link = join(await scratchDir(), 'copypasta')
    await symlink(main, link)
    const result = await run(link, ['--help'], { timeoutMs: 20_000 })
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('usage: copypasta')
  })
})
