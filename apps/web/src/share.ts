import { openTable, wait } from './idb.ts'

// What the phone's share menu handed to the app, kept only until the user taps something or this long passes.
export type Shared = { title: string; text: string; url: string; files: File[]; at: number }

export const SHARE_PATH = '/share'
export const SHARE_TTL_MS = 10 * 60_000
export const MAX_SHARED_FILES = 10
const MAX_SHARED_TEXT = 100_000

export type ShareStore = {
  put(item: Shared): Promise<void>
  // The pending item, or nothing if there is none or it is older than the limit (which is then deleted).
  load(now: number): Promise<Shared | undefined>
  clear(): Promise<void>
}

const KEY = 'item'

// A separate database from the pairing data, so the service worker never touches keys.
export function openShareStore(idb: IDBFactory, name = 'copy-pasta-share'): ShareStore {
  const table = openTable(idb, name, 'share')
  const clear = () =>
    table.transact('readwrite', async (store) => {
      await wait(store.delete(KEY))
    })
  return {
    put: (item) =>
      table.transact('readwrite', async (store) => {
        await wait(store.put(item, KEY))
      }),
    async load(now) {
      const item = (await table.transact('readonly', (store) => wait(store.get(KEY)))) as
        | Shared
        | undefined
      if (!item) return undefined
      if (now - item.at > SHARE_TTL_MS || item.at > now) {
        await clear()
        return undefined
      }
      return item
    },
    clear,
  }
}

const field = (form: FormData, name: string): string => {
  const value = form.get(name)
  return typeof value === 'string' ? value.slice(0, MAX_SHARED_TEXT) : ''
}

// Nothing is returned when the share held nothing the app can use.
export function sharedFromForm(form: FormData, now: number): Shared | undefined {
  const files = form
    .getAll('files')
    .filter((value): value is File => typeof value !== 'string')
    .slice(0, MAX_SHARED_FILES)
  const item = {
    title: field(form, 'title'),
    text: field(form, 'text'),
    url: field(form, 'url'),
    files,
    at: now,
  }
  return item.text || item.url || item.title || files.length > 0 ? item : undefined
}
