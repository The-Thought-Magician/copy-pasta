import { join } from 'node:path'
import { z } from 'zod'
import { check, parseJson, readSecretFile, writeFileAtomic } from './store.ts'

const ownerSchema = z.strictObject({ owner: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) })

// The id the laptop was told to use as the owner. Whether that device is still paired is for the caller to check.
export type OwnerStore = { get(): string | undefined; set(id: string): Promise<void> }

export function memoryOwner(): OwnerStore {
  let owner: string | undefined
  return {
    get: () => owner,
    async set(id) {
      owner = id
    },
  }
}

export async function openOwner(dir: string): Promise<OwnerStore> {
  const path = join(dir, 'owner.json')
  const text = await readSecretFile(path)
  let owner =
    text === undefined
      ? undefined
      : check(ownerSchema, parseJson(text, 'owner.json'), 'owner.json').owner
  return {
    get: () => owner,
    async set(id) {
      await writeFileAtomic(path, JSON.stringify({ owner: id }))
      owner = id
    },
  }
}
