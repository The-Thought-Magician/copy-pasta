export function wait<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export type Table = {
  // The work runs inside one transaction: it commits as a whole or not at all.
  transact<T>(mode: IDBTransactionMode, work: (table: IDBObjectStore) => Promise<T>): Promise<T>
}

export function openTable(idb: IDBFactory, name: string, table: string): Table {
  let opened: Promise<IDBDatabase> | undefined

  function database(): Promise<IDBDatabase> {
    opened ??= (() => {
      const request = idb.open(name, 1)
      request.onupgradeneeded = () => request.result.createObjectStore(table)
      return wait(request)
    })()
    return opened
  }

  return {
    async transact(mode, work) {
      const transaction = (await database()).transaction(table, mode)
      const done = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve()
        transaction.onabort = () => reject(new Error('transaction aborted'))
      })
      try {
        const result = await work(transaction.objectStore(table))
        await done
        return result
      } catch (error) {
        done.catch(() => {})
        try {
          transaction.abort()
        } catch {
          // Already finished: nothing to undo.
        }
        throw error
      }
    },
  }
}
