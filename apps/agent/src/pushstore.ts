import { join } from 'node:path'
import { pushModes, pushSubscription } from '@copy-pasta/protocol'
import { z } from 'zod'
import { check, parseJson, readSecretFile, writeFileAtomic } from './store.ts'

const entrySchema = z.strictObject({ sub: pushSubscription, modes: pushModes })
const fileSchema = z.strictObject({
  subs: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), entrySchema),
})

export type PushEntry = z.infer<typeof entrySchema>

// What each device asked for: its push subscription and which kinds it wants. A device with no entry has notifications off.
export type PushStore = {
  ids(): string[]
  get(id: string): PushEntry | undefined
  set(id: string, entry: PushEntry): Promise<void>
  remove(id: string): Promise<boolean>
}

function build(
  initial: Record<string, PushEntry>,
  save: (text: string) => Promise<void>,
): PushStore {
  let subs = initial
  let tail: Promise<unknown> = Promise.resolve()
  function change<T>(
    edit: (current: Record<string, PushEntry>) => { next: typeof subs; result: T },
  ) {
    const run = async (): Promise<T> => {
      const { next, result } = edit(subs)
      await save(JSON.stringify({ subs: next }))
      subs = next
      return result
    }
    const done = tail.then(run)
    tail = done.catch(() => undefined)
    return done
  }
  return {
    ids: () => Object.keys(subs),
    get: (id) => {
      const found = subs[id]
      return found && structuredClone(found)
    },
    set: (id, entry) =>
      change((current) => ({
        next: { ...current, [id]: structuredClone(entry) },
        result: undefined,
      })),
    remove: (id) =>
      change((current) => {
        if (!(id in current)) return { next: current, result: false }
        const { [id]: _gone, ...rest } = current
        return { next: rest, result: true }
      }),
  }
}

export async function openPushStore(dir: string): Promise<PushStore> {
  const path = join(dir, 'push.json')
  const text = await readSecretFile(path)
  const initial =
    text === undefined ? {} : check(fileSchema, parseJson(text, 'push.json'), 'push.json').subs
  return build(initial, (data) => writeFileAtomic(path, data))
}

export function memoryPushStore(): PushStore {
  return build({}, async () => undefined)
}
