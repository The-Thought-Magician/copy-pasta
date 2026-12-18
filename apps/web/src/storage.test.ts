import { generateIdentity } from '@copy-pasta/protocol'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import {
  type Credentials,
  MAX_COMMAND_CHARS,
  MAX_COMMANDS,
  openStore,
  parseCommands,
  requestPersistence,
} from './storage.ts'

async function sample(token = 'tok1', key = 1): Promise<Credentials> {
  const identity = await generateIdentity()
  return {
    deviceId: 'dev1',
    deviceKey: identity.privateKey,
    devicePublicKey: identity.publicKey,
    agentKey: new Uint8Array([4, key, 2, 3]),
    credentialId: 'AQIDBA',
    token,
  }
}

describe('store', () => {
  it('has no laptop before pairing', async () => {
    expect(await openStore(new IDBFactory()).list()).toEqual({ laptops: [], selected: undefined })
  })

  it('keeps the credentials including the non-extractable key object', async () => {
    const store = openStore(new IDBFactory())
    const creds = await sample()
    await store.save(creds)
    const { laptops, selected } = await store.list()
    const back = laptops[0]?.credentials
    expect(selected).toBe(laptops[0]?.id)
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
    expect((await openStore(idb).list()).laptops[0]?.credentials.deviceId).toBe('dev1')
  })

  it('keeps several laptops, each with its own keys, and selects the one paired last', async () => {
    const store = openStore(new IDBFactory())
    await store.save(await sample('a', 1))
    await store.save(await sample('b', 2))
    const { laptops, selected } = await store.list()
    expect(laptops.map((l) => l.credentials.token)).toEqual(['a', 'b'])
    expect(selected).toBe(laptops[1]?.id)
    expect(new Set(laptops.map((l) => l.id)).size).toBe(2)
  })

  it('replaces the record when the same laptop is paired again, keeping its name and id', async () => {
    const store = openStore(new IDBFactory())
    await store.save(await sample('a', 1))
    await store.save(await sample('other', 2))
    const id = (await store.list()).laptops[0]?.id ?? ''
    await store.saveHost(id, 'LAPTOP-EXAMPLE')
    await store.save(await sample('again', 1))
    const { laptops, selected } = await store.list()
    expect(laptops).toHaveLength(2)
    expect(selected).toBe(id)
    expect(laptops[0]).toMatchObject({ id, host: 'LAPTOP-EXAMPLE' })
    expect(laptops[0]?.credentials.token).toBe('again')
    expect(laptops[1]?.credentials.token).toBe('other')
  })

  it('selects a laptop, and falls back to the first when the chosen one is gone', async () => {
    const store = openStore(new IDBFactory())
    await store.save(await sample('a', 1))
    await store.save(await sample('b', 2))
    const [first, second] = (await store.list()).laptops
    await store.select(first?.id ?? '')
    expect((await store.list()).selected).toBe(first?.id)
    await store.select('missing')
    expect((await store.list()).selected).toBe(first?.id)
    await store.remove(first?.id ?? '')
    expect((await store.list()).selected).toBe(second?.id)
  })

  it('replaces only the token, of only that laptop', async () => {
    const store = openStore(new IDBFactory())
    await store.save(await sample('a', 1))
    await store.save(await sample('b', 2))
    const [first, second] = (await store.list()).laptops
    await store.saveToken(first?.id ?? '', 'tok2')
    const back = (await store.list()).laptops
    expect(back[0]?.credentials.token).toBe('tok2')
    expect(back[0]?.credentials.deviceId).toBe('dev1')
    expect(back[1]?.credentials.token).toBe(second?.credentials.token)
  })

  it('stores the host name', async () => {
    const store = openStore(new IDBFactory())
    await store.save(await sample())
    const id = (await store.list()).laptops[0]?.id ?? ''
    await store.saveHost(id, 'LAPTOP-EXAMPLE')
    expect((await store.list()).laptops[0]?.host).toBe('LAPTOP-EXAMPLE')
  })

  it('refuses to change a laptop that is not paired', async () => {
    const store = openStore(new IDBFactory())
    await expect(store.saveToken('x', 'y')).rejects.toThrow('not paired')
    await expect(store.saveHost('x', 'y')).rejects.toThrow('not paired')
  })

  it('forgets one laptop and its commands, and leaves the others', async () => {
    const store = openStore(new IDBFactory())
    await store.save(await sample('a', 1))
    await store.save(await sample('b', 2))
    const [first, second] = (await store.list()).laptops
    await store.saveCommands(first?.id ?? '', [{ id: 'c1', text: 'ls', enter: true }])
    await store.saveCommands(second?.id ?? '', [{ id: 'c2', text: 'pwd', enter: false }])
    await store.remove(second?.id ?? '')
    const back = await store.list()
    expect(back.laptops.map((l) => l.id)).toEqual([first?.id])
    expect(back.selected).toBe(first?.id)
    expect(await store.loadCommands(second?.id ?? '')).toEqual([])
    expect(await store.loadCommands(first?.id ?? '')).toHaveLength(1)
    await store.remove(first?.id ?? '')
    expect(await store.list()).toEqual({ laptops: [], selected: undefined })
  })

  it('forgets a laptop that is not the selected one, and one that was never stored', async () => {
    const store = openStore(new IDBFactory())
    await store.remove('nothing')
    await store.save(await sample('a', 1))
    await store.save(await sample('b', 2))
    const [first, second] = (await store.list()).laptops
    await store.remove(first?.id ?? '')
    expect((await store.list()).selected).toBe(second?.id)
  })

  it('keeps saved commands per laptop', async () => {
    const store = openStore(new IDBFactory())
    expect(await store.loadCommands('a')).toEqual([])
    await store.saveCommands('a', [{ id: '1', text: 'git status', enter: true }])
    await store.saveCommands('b', [{ id: '2', text: 'htop', enter: false }])
    expect(await store.loadCommands('a')).toEqual([{ id: '1', text: 'git status', enter: true }])
    expect(await store.loadCommands('b')).toEqual([{ id: '2', text: 'htop', enter: false }])
  })

  it('reports a database that cannot be opened', async () => {
    const idb = {
      open() {
        const request: { error: Error; onerror?: () => void } = { error: new Error('denied') }
        queueMicrotask(() => request.onerror?.())
        return request
      },
    } as unknown as IDBFactory
    await expect(openStore(idb).list()).rejects.toThrow('denied')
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
    const store = openStore(new IDBFactory())
    await store.save(await sample())
    const bad = { ...(await sample('x', 2)), deviceKey: () => 1 } as unknown as Credentials
    await expect(store.save(bad)).rejects.toThrow()
  })
})

describe('the old single credentials record', () => {
  async function withLegacy(idb: IDBFactory, creds: Credentials) {
    const open = idb.open('copy-pasta', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('device')
    const db = await new Promise<IDBDatabase>((resolve) => {
      open.onsuccess = () => resolve(open.result)
    })
    const transaction = db.transaction('device', 'readwrite')
    transaction.objectStore('device').put(creds, 'credentials')
    await new Promise((resolve) => {
      transaction.oncomplete = resolve
    })
    db.close()
  }

  async function keys(idb: IDBFactory): Promise<unknown[]> {
    const open = idb.open('copy-pasta', 1)
    const db = await new Promise<IDBDatabase>((resolve) => {
      open.onsuccess = () => resolve(open.result)
    })
    const request = db.transaction('device').objectStore('device').getAllKeys()
    const found = await new Promise<unknown[]>((resolve) => {
      request.onsuccess = () => resolve(request.result)
    })
    db.close()
    return found
  }

  it('moves into the list on the first load and is gone from its old key', async () => {
    const idb = new IDBFactory()
    const creds = await sample('old')
    await withLegacy(idb, creds)
    const { laptops, selected } = await openStore(idb).list()
    expect(laptops).toHaveLength(1)
    expect(laptops[0]).toMatchObject({ host: '' })
    expect(laptops[0]?.credentials.token).toBe('old')
    expect(selected).toBe(laptops[0]?.id)
    expect(await keys(idb)).not.toContain('credentials')
    expect((await openStore(idb).list()).laptops[0]?.id).toBe(laptops[0]?.id)
  })

  it('is not lost when the move is interrupted, and moves on the next load', async () => {
    const idb = new IDBFactory()
    await withLegacy(idb, await sample('old'))
    const remove = IDBObjectStore.prototype.delete
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      this.transaction.abort()
      return remove.apply(this, args)
    })
    await expect(openStore(idb).list()).rejects.toBeDefined()
    vi.restoreAllMocks()
    expect(await keys(idb)).toEqual(['credentials'])
    const { laptops } = await openStore(idb).list()
    expect(laptops[0]?.credentials.token).toBe('old')
    expect(await keys(idb)).not.toContain('credentials')
  })

  it('does not list a laptop twice when both records exist', async () => {
    const idb = new IDBFactory()
    const store = openStore(idb)
    await store.save(await sample('new'))
    await withLegacy(idb, await sample('old'))
    const { laptops } = await openStore(idb).list()
    expect(laptops).toHaveLength(1)
    expect(await keys(idb)).not.toContain('credentials')
  })
})

describe('parseCommands', () => {
  const ok = { id: 'a', text: 'ls', enter: false }

  it('keeps well-formed commands in order', () => {
    expect(parseCommands([ok, { ...ok, id: 'b' }]).map((c) => c.id)).toEqual(['a', 'b'])
  })

  it('drops anything malformed, empty or too long, and anything that is not a list', () => {
    const bad = [
      null,
      { ...ok, id: 1 },
      { ...ok, text: 4 },
      { ...ok, text: '' },
      { ...ok, text: 'x'.repeat(MAX_COMMAND_CHARS + 1) },
      { ...ok, enter: 'yes' },
    ]
    expect(parseCommands([...bad, ok])).toEqual([ok])
    expect(parseCommands('ls')).toEqual([])
    expect(parseCommands(undefined)).toEqual([])
  })

  it('accepts the longest command and stops at the most commands', () => {
    const longest = { ...ok, text: 'x'.repeat(MAX_COMMAND_CHARS) }
    expect(parseCommands([longest])).toEqual([longest])
    const many = Array.from({ length: MAX_COMMANDS + 5 }, (_, i) => ({ ...ok, id: `c${i}` }))
    expect(parseCommands(many)).toHaveLength(MAX_COMMANDS)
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
