import { generateIdentity } from '@copy-pasta/protocol'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import { type Credentials, openStore, requestPersistence } from './storage.ts'

async function sample(token = 'tok1'): Promise<Credentials> {
  const identity = await generateIdentity()
  return {
    deviceId: 'dev1',
    deviceKey: identity.privateKey,
    devicePublicKey: identity.publicKey,
    agentKey: new Uint8Array([4, 1, 2, 3]),
    credentialId: 'AQIDBA',
    token,
  }
}

describe('store', () => {
  it('has nothing before pairing', async () => {
    expect(await openStore(new IDBFactory()).load()).toBeUndefined()
  })

  it('keeps the credentials including the non-extractable key object', async () => {
    const store = openStore(new IDBFactory())
    const creds = await sample()
    await store.save(creds)
    const back = await store.load()
    expect(back?.deviceId).toBe('dev1')
    expect([...(back?.agentKey ?? [])]).toEqual([...creds.agentKey])
    expect([...(back?.devicePublicKey ?? [])]).toEqual([...creds.devicePublicKey])
    expect(back?.credentialId).toBe('AQIDBA')
    expect(back?.token).toBe('tok1')
    expect(back?.deviceKey.type).toBe('private')
    expect(back?.deviceKey.extractable).toBe(false)
  })

  it('survives a new store on the same database', async () => {
    const idb = new IDBFactory()
    await openStore(idb).save(await sample())
    expect((await openStore(idb).load())?.deviceId).toBe('dev1')
  })

  it('replaces only the token', async () => {
    const store = openStore(new IDBFactory())
    await store.save(await sample())
    await store.saveToken('tok2')
    const back = await store.load()
    expect(back?.token).toBe('tok2')
    expect(back?.deviceId).toBe('dev1')
  })

  it('refuses to save a token when nothing is paired', async () => {
    await expect(openStore(new IDBFactory()).saveToken('x')).rejects.toThrow('not paired')
  })

  it('forgets everything on clear', async () => {
    const store = openStore(new IDBFactory())
    await store.save(await sample())
    await store.clear()
    expect(await store.load()).toBeUndefined()
  })

  it('reports a database that cannot be opened', async () => {
    const idb = {
      open() {
        const request: { error: Error; onerror?: () => void } = { error: new Error('denied') }
        queueMicrotask(() => request.onerror?.())
        return request
      },
    } as unknown as IDBFactory
    await expect(openStore(idb).load()).rejects.toThrow('denied')
  })

  it('reports an aborted transaction', async () => {
    const put = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      const request = put.apply(this, args)
      this.transaction.abort()
      return request
    })
    await expect(openStore(new IDBFactory()).save(await sample())).rejects.toBeDefined()
    vi.restoreAllMocks()
  })

  it('reports a value that cannot be stored', async () => {
    const idb = new IDBFactory()
    const store = openStore(idb)
    await store.save(await sample())
    const bad = { ...(await sample()), deviceKey: () => 1 } as unknown as Credentials
    await expect(store.save(bad)).rejects.toThrow()
  })
})

describe('requestPersistence', () => {
  it('asks the browser to keep the storage', async () => {
    const storage = { persisted: vi.fn(async () => false), persist: vi.fn(async () => true) }
    expect(await requestPersistence(storage)).toBe(true)
    expect(storage.persist).toHaveBeenCalledOnce()
  })

  it('does not ask again when storage is already persistent', async () => {
    const storage = { persisted: vi.fn(async () => true), persist: vi.fn(async () => true) }
    expect(await requestPersistence(storage)).toBe(true)
    expect(storage.persist).not.toHaveBeenCalled()
  })

  it('returns false when the browser has no storage manager', async () => {
    expect(await requestPersistence(undefined)).toBe(false)
  })
})
