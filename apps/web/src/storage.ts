import { randomId } from '@copy-pasta/protocol'
import { openTable, wait } from './idb.ts'

export type Credentials = {
  deviceId: string
  deviceKey: CryptoKey
  devicePublicKey: Uint8Array<ArrayBuffer>
  agentKey: Uint8Array<ArrayBuffer>
  credentialId: string
  token: string
}

// One paired laptop. The host name is learned on the first connection, so it is empty until then.
export type Laptop = { id: string; host: string; credentials: Credentials }

export type SavedCommand = { id: string; text: string; enter: boolean }

export const MAX_COMMANDS = 50
export const MAX_COMMAND_CHARS = 1000

export type Store = {
  list(): Promise<{ laptops: Laptop[]; selected: string | undefined }>
  // Adds a laptop and selects it; pairing the same laptop again replaces its record.
  save(credentials: Credentials): Promise<void>
  select(id: string): Promise<void>
  saveToken(id: string, token: string): Promise<void>
  saveHost(id: string, host: string): Promise<void>
  remove(id: string): Promise<void>
  loadCommands(id: string): Promise<SavedCommand[]>
  saveCommands(id: string, commands: SavedCommand[]): Promise<void>
}

const TABLE = 'device'
// The record an earlier version kept for its one laptop.
const LEGACY = 'credentials'
const LAPTOPS = 'laptops'
const SELECTED = 'selected'
const commandsKey = (id: string) => `commands:${id}`

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((value, index) => value === b[index])

export function parseCommands(value: unknown): SavedCommand[] {
  if (!Array.isArray(value)) return []
  const found: SavedCommand[] = []
  for (const item of value) {
    if (found.length === MAX_COMMANDS) break
    if (
      item &&
      typeof item.id === 'string' &&
      typeof item.text === 'string' &&
      item.text.length > 0 &&
      item.text.length <= MAX_COMMAND_CHARS &&
      typeof item.enter === 'boolean'
    ) {
      found.push({ id: item.id, text: item.text, enter: item.enter })
    }
  }
  return found
}

export function openStore(idb: IDBFactory, name = 'copy-pasta'): Store {
  const table = openTable(idb, name, TABLE)

  const read = async <T>(store: IDBObjectStore, key: string) =>
    (await wait(store.get(key))) as T | undefined

  async function change(id: string, update: (laptop: Laptop) => Laptop): Promise<void> {
    await table.transact('readwrite', async (store) => {
      const laptops = (await read<Laptop[]>(store, LAPTOPS)) ?? []
      if (!laptops.some((laptop) => laptop.id === id)) throw new Error('not paired')
      await wait(
        store.put(
          laptops.map((l) => (l.id === id ? update(l) : l)),
          LAPTOPS,
        ),
      )
    })
  }

  return {
    // The old single record moves into the list in the same transaction that deletes it, so an interrupted move leaves it where it was.
    list: () =>
      table.transact('readwrite', async (store) => {
        let laptops = (await read<Laptop[]>(store, LAPTOPS)) ?? []
        const legacy = await read<Credentials>(store, LEGACY)
        if (legacy) {
          if (!laptops.some((l) => sameBytes(l.credentials.agentKey, legacy.agentKey))) {
            laptops = [...laptops, { id: randomId(), host: '', credentials: legacy }]
          }
          await wait(store.put(laptops, LAPTOPS))
          await wait(store.delete(LEGACY))
        }
        const chosen = await read<string>(store, SELECTED)
        return { laptops, selected: (laptops.find((l) => l.id === chosen) ?? laptops[0])?.id }
      }),
    async save(credentials) {
      await table.transact('readwrite', async (store) => {
        const laptops = (await read<Laptop[]>(store, LAPTOPS)) ?? []
        const known = laptops.find((l) => sameBytes(l.credentials.agentKey, credentials.agentKey))
        const id = known?.id ?? randomId()
        const next = { id, host: known?.host ?? '', credentials }
        await wait(
          store.put(
            known ? laptops.map((l) => (l === known ? next : l)) : [...laptops, next],
            LAPTOPS,
          ),
        )
        await wait(store.put(id, SELECTED))
      })
    },
    async select(id) {
      await table.transact('readwrite', async (store) => {
        await wait(store.put(id, SELECTED))
      })
    },
    saveToken: (id, token) =>
      change(id, (l) => ({ ...l, credentials: { ...l.credentials, token } })),
    saveHost: (id, host) => change(id, (l) => ({ ...l, host })),
    async remove(id) {
      await table.transact('readwrite', async (store) => {
        const laptops = ((await read<Laptop[]>(store, LAPTOPS)) ?? []).filter((l) => l.id !== id)
        await wait(store.put(laptops, LAPTOPS))
        await wait(store.delete(commandsKey(id)))
        if ((await read<string>(store, SELECTED)) === id) await wait(store.delete(SELECTED))
      })
    },
    loadCommands: (id) =>
      table.transact('readonly', async (store) =>
        parseCommands(await read(store, commandsKey(id))),
      ),
    async saveCommands(id, commands) {
      await table.transact('readwrite', async (store) => {
        await wait(store.put(parseCommands(commands), commandsKey(id)))
      })
    },
  }
}

type PersistentStorage = { persisted(): Promise<boolean>; persist(): Promise<boolean> }

export async function requestPersistence(storage: PersistentStorage | undefined): Promise<boolean> {
  if (!storage) return false
  return (await storage.persisted()) || storage.persist()
}
