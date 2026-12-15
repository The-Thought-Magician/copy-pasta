export type Credentials = {
  deviceId: string
  deviceKey: CryptoKey
  devicePublicKey: Uint8Array<ArrayBuffer>
  agentKey: Uint8Array<ArrayBuffer>
  credentialId: string
  token: string
}

export type Store = {
  load(): Promise<Credentials | undefined>
  save(credentials: Credentials): Promise<void>
  saveToken(token: string): Promise<void>
  clear(): Promise<void>
}

const TABLE = 'device'
const KEY = 'credentials'

function wait<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export function openStore(idb: IDBFactory, name = 'copy-pasta'): Store {
  let opened: Promise<IDBDatabase> | undefined

  function database(): Promise<IDBDatabase> {
    opened ??= (() => {
      const request = idb.open(name, 1)
      request.onupgradeneeded = () => request.result.createObjectStore(TABLE)
      return wait(request)
    })()
    return opened
  }

  async function run<T>(mode: IDBTransactionMode, act: (table: IDBObjectStore) => IDBRequest<T>) {
    const transaction = (await database()).transaction(TABLE, mode)
    const request = wait(act(transaction.objectStore(TABLE)))
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(new Error('transaction aborted'))
    })
    const [result] = await Promise.all([request, done])
    return result
  }

  const load = (): Promise<Credentials | undefined> =>
    run('readonly', (table) => table.get(KEY) as IDBRequest<Credentials | undefined>)

  return {
    load,
    async save(credentials) {
      await run('readwrite', (table) => table.put(credentials, KEY))
    },
    async saveToken(token) {
      const current = await load()
      if (!current) throw new Error('not paired')
      await run('readwrite', (table) => table.put({ ...current, token }, KEY))
    },
    async clear() {
      await run('readwrite', (table) => table.delete(KEY))
    },
  }
}

type PersistentStorage = { persisted(): Promise<boolean>; persist(): Promise<boolean> }

export async function requestPersistence(storage: PersistentStorage | undefined): Promise<boolean> {
  if (!storage) return false
  return (await storage.persisted()) || storage.persist()
}
