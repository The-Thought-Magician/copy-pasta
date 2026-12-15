import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach } from 'vitest'

const root = fileURLToPath(new URL('../../../.scratch', import.meta.url))
const made: string[] = []

afterEach(async () => {
  await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

export async function scratchDir(): Promise<string> {
  await mkdir(root, { recursive: true })
  const dir = await mkdtemp(join(root, 't-'))
  made.push(dir)
  return dir
}
