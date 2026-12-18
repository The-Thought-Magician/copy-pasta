import { generateIdentity, laptopTag } from '@copy-pasta/protocol'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../test/fake-connection.ts'
import { makeToken } from '../test/tokens.ts'
import { openShareStore } from './share.ts'
import { type Laptop, openStore } from './storage.ts'
import {
  buildAppProps,
  deviceName,
  laptopCredentials,
  rememberHost,
  schedule,
  tokenSaver,
} from './wiring.ts'

const TOKEN = makeToken(Date.now() + 3_600_000)

class FakeSocket {
  static instances: FakeSocket[] = []
  url: string
  protocols: string[]
  binaryType = ''
  readyState = 0
  constructor(url: string, protocols: string[]) {
    this.url = url
    this.protocols = protocols
    FakeSocket.instances.push(this)
  }
  close() {}
  send() {}
}

function env(
  options: { url?: string; agent?: string; standalone?: boolean; clipboard?: boolean } = {},
) {
  const win = Object.create(window) as Window & typeof globalThis
  const location = new URL(options.url ?? 'https://paste.example.com/')
  Object.defineProperty(win, 'location', { value: location })
  const replaceState = vi.fn()
  Object.defineProperty(win, 'history', { value: { replaceState } })
  Object.defineProperty(win, 'navigator', {
    value: {
      userAgent: options.agent ?? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)',
      standalone: options.standalone ?? true,
      mediaDevices: undefined,
      storage: undefined,
      clipboard:
        options.clipboard === false
          ? undefined
          : { readText: async () => 'clip', writeText: vi.fn(async () => {}) },
      share: vi.fn(async () => {}),
    },
  })
  Object.defineProperty(win, 'matchMedia', { value: () => ({ matches: false }) })
  const indexedDB = new IDBFactory()
  return {
    win,
    indexedDB,
    replaceState,
    env: { window: win, indexedDB, WebSocket: FakeSocket as unknown as typeof WebSocket },
  }
}

afterEach(() => {
  FakeSocket.instances = []
  vi.restoreAllMocks()
})

describe('buildAppProps', () => {
  it('reads the platform, the install state and removes the pairing fragment at once', async () => {
    const e = env({ url: 'https://paste.example.com/#pair=abc' })
    Object.defineProperty(e.win.location, 'hash', { value: '#pair=abc', configurable: true })
    const props = await buildAppProps(e.env)
    expect(props.initialCode).toBe('abc')
    expect(e.replaceState).toHaveBeenCalled()
    expect(props.platform).toBe('ios')
    expect(props.standalone).toBe(true)
    expect(props.laptops).toEqual([])
    expect(props.selectedId).toBeUndefined()
    expect(props.share).toBeUndefined()
  })

  it('has no pairing code and is not standalone in a plain tab', async () => {
    const e = env({ standalone: false, agent: 'Mozilla/5.0 (X11; Linux)' })
    const props = await buildAppProps(e.env)
    expect(props.initialCode).toBeUndefined()
    expect(props.standalone).toBe(false)
    expect(props.platform).toBe('other')
  })

  it('asks the browser to keep its storage', async () => {
    const e = env()
    const persist = vi.fn(async () => true)
    Object.defineProperty(e.win.navigator, 'storage', {
      value: { persisted: async () => false, persist },
    })
    await buildAppProps(e.env)
    expect(persist).toHaveBeenCalledOnce()
  })

  it('loads stored credentials and builds a session on demand', async () => {
    const e = env()
    const identity = await generateIdentity()
    await openStore(e.indexedDB).save({
      deviceId: 'dev1',
      deviceKey: identity.privateKey,
      devicePublicKey: identity.publicKey,
      agentKey: identity.publicKey,
      credentialId: 'c',
      token: TOKEN,
    })
    const props = await buildAppProps(e.env)
    expect(props.laptops[0]?.credentials.deviceId).toBe('dev1')
    expect(props.selectedId).toBe(props.laptops[0]?.id)
    expect(await props.tagOf(props.laptops[0] as Laptop)).toBe(await laptopTag(identity.publicKey))
    const services = props.startSession(props.laptops[0] as Laptop)
    services.conn.start()
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1))
    expect(FakeSocket.instances[0]?.url).toBe('wss://paste.example.com/api/ws')
    expect(FakeSocket.instances[0]?.protocols).toEqual(['cp.v1', TOKEN])
    services.conn.stop()
    expect(await services.clipboard.readText()).toBe('clip')
    await services.clipboard.writeText('x')
    expect(typeof services.createTerminal).toBe('function')
    expect(services.viewport.height()).toBeGreaterThan(0)
    expect(services.transfers.getSnapshot()).toEqual([])
    const cancel = services.schedule(() => {}, 1000)
    cancel()
  })

  it('uses ws for a page served over plain http', async () => {
    const e = env({ url: 'http://localhost:5173/' })
    const props = await buildAppProps(e.env)
    const services = props.startSession(await laptop())
    services.conn.start()
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1))
    expect(FakeSocket.instances[0]?.url).toBe('ws://localhost:5173/api/ws')
    services.conn.stop()
  })

  it('cannot paste or copy when the browser has no clipboard', async () => {
    const e = env({ clipboard: false })
    const props = await buildAppProps(e.env)
    const services = props.startSession(await laptop())
    await expect(services.clipboard.readText()).rejects.toThrow()
    await expect(services.clipboard.writeText('x')).rejects.toThrow()
  })

  it('forgets everything it stored', async () => {
    const e = env()
    const identity = await generateIdentity()
    const store = openStore(e.indexedDB)
    await store.save({
      deviceId: 'dev1',
      deviceKey: identity.privateKey,
      devicePublicKey: identity.publicKey,
      agentKey: identity.publicKey,
      credentialId: 'c',
      token: TOKEN,
    })
    const props = await buildAppProps(e.env)
    await props.forget(props.selectedId as string)
    expect((await store.list()).laptops).toEqual([])
    expect((await props.loadLaptops()).laptops).toEqual([])
  })

  it('pairs through the real flow and reports a bad code', async () => {
    const e = env()
    const props = await buildAppProps(e.env)
    expect(await props.pair('not a code', () => {}).done).toEqual({ ok: false, reason: 'invalid' })
  })

  it('opens the camera through the browser', async () => {
    const e = env()
    const props = await buildAppProps(e.env)
    await expect(props.camera.open()).rejects.toMatchObject({ kind: 'unavailable' })
  })

  it('saves a received file through a link when sharing is not offered', async () => {
    const e = env()
    const createObjectURL = vi.fn(() => 'blob:x')
    Object.defineProperty(e.win, 'URL', { value: { createObjectURL, revokeObjectURL: vi.fn() } })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const services = await session(e)
    await services.save(new Blob(['x']), 'a.txt')
    expect(createObjectURL).toHaveBeenCalled()
    expect(click).toHaveBeenCalled()
  })

  it('opens the share sheet where the browser can share files', async () => {
    const e = env()
    const share = vi.fn(async () => {})
    Object.defineProperty(e.win.navigator, 'canShare', { value: () => true })
    Object.defineProperty(e.win.navigator, 'share', { value: share })
    const services = await session(e)
    await services.save(new Blob(['x']), 'a.txt')
    expect(share).toHaveBeenCalledOnce()
  })
})

async function session(e: ReturnType<typeof env>) {
  const props = await buildAppProps(e.env)
  return props.startSession(await laptop())
}

async function laptop(host = ''): Promise<Laptop> {
  const identity = await generateIdentity()
  return {
    id: 'l1',
    host,
    credentials: {
      deviceId: 'd',
      deviceKey: identity.privateKey,
      devicePublicKey: identity.publicKey,
      agentKey: identity.publicKey,
      credentialId: 'c',
      token: TOKEN,
    },
  }
}

describe('several laptops, saved commands and shares', () => {
  async function paired(e: ReturnType<typeof env>, count: number) {
    const store = openStore(e.indexedDB)
    for (let i = 0; i < count; i += 1) {
      const identity = await generateIdentity()
      await store.save({
        deviceId: `dev${i}`,
        deviceKey: identity.privateKey,
        devicePublicKey: identity.publicKey,
        agentKey: identity.publicKey,
        credentialId: `c${i}`,
        token: TOKEN,
      })
    }
    return store
  }

  it('lists every laptop, selects the last paired, and switches', async () => {
    const e = env()
    await paired(e, 2)
    const props = await buildAppProps(e.env)
    expect(props.laptops).toHaveLength(2)
    expect(props.selectedId).toBe(props.laptops[1]?.id)
    await props.select(props.laptops[0]?.id as string)
    expect((await props.loadLaptops()).selected).toBe(props.laptops[0]?.id)
  })

  it('keeps tokens, commands and names for each laptop apart', async () => {
    const e = env()
    const store = await paired(e, 2)
    const props = await buildAppProps(e.env)
    const [one, two] = props.laptops as [Laptop, Laptop]
    const a = props.startSession(one)
    const b = props.startSession(two)
    await a.commands.save([{ id: '1', text: 'ls', enter: true }])
    expect(await a.commands.load()).toHaveLength(1)
    expect(await b.commands.load()).toEqual([])
    expect((await store.list()).laptops).toHaveLength(2)
  })

  it('hands over a pending share and clears it', async () => {
    const e = env()
    await paired(e, 1)
    const shares = openShareStore(e.indexedDB)
    await shares.put({ title: '', text: 'hi', url: '', files: [], at: Date.now() })
    const props = await buildAppProps(e.env)
    expect(props.share?.text).toBe('hi')
    await props.clearShare()
    expect(await shares.load(Date.now())).toBeUndefined()
  })

  it('starts without a share, and clears without error, when the share store cannot be opened', async () => {
    const e = env()
    const real = e.indexedDB
    const broken = {
      open(name: string, version?: number) {
        if (name !== 'copy-pasta-share') return real.open(name, version)
        const request: { error: Error; onerror?: () => void } = { error: new Error('denied') }
        queueMicrotask(() => request.onerror?.())
        return request
      },
    } as unknown as IDBFactory
    const props = await buildAppProps({ ...e.env, indexedDB: broken })
    expect(props.share).toBeUndefined()
    await expect(props.clearShare()).resolves.toBeUndefined()
  })

  it('hands the page address to pairing, so a code for another address is refused', async () => {
    const e = env()
    const props = await buildAppProps(e.env)
    const result = await props.pair('https://other.example.org/#pair=abc', () => {}).done
    expect(result).toEqual({ ok: false, reason: 'elsewhere' })
  })
})

describe('laptopCredentials', () => {
  it('reads the credentials of the one laptop asked for, and nothing for one that is gone', async () => {
    const laptops = [
      { id: 'a', credentials: { token: 'ta' } },
      { id: 'b', credentials: { token: 'tb' } },
    ] as unknown as Laptop[]
    const store = { list: async () => ({ laptops, selected: 'a' }) }
    expect((await laptopCredentials(store, 'b').load())?.token).toBe('tb')
    expect(await laptopCredentials(store, 'c').load()).toBeUndefined()
  })
})

describe('tokenSaver', () => {
  it('saves a token for the laptop it was made for, and no other', async () => {
    const store = openStore(new IDBFactory())
    for (const key of [1, 2]) {
      const identity = await generateIdentity()
      await store.save({
        deviceId: `d${key}`,
        deviceKey: identity.privateKey,
        devicePublicKey: identity.publicKey,
        agentKey: identity.publicKey,
        credentialId: 'c',
        token: 'old',
      })
    }
    const [one, two] = (await store.list()).laptops
    await tokenSaver(store, one?.id as string)('new')
    const back = (await store.list()).laptops
    expect(back[0]?.credentials.token).toBe('new')
    expect(back[1]?.credentials.token).toBe(two?.credentials.token)
  })
})

describe('rememberHost', () => {
  it('saves a name when it first appears or changes, never an empty one', () => {
    const conn = new FakeConnection()
    conn.snapshot = { ...conn.snapshot, host: '' }
    const save = vi.fn(async () => {})
    rememberHost(conn, { id: 'l1', host: 'OLD' }, { saveHost: save })
    conn.set({ host: '' })
    conn.set({ host: 'OLD' })
    expect(save).not.toHaveBeenCalled()
    conn.set({ host: 'NEW' })
    conn.set({ host: 'NEW' })
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith('l1', 'NEW')
  })

  it('ignores a name that could not be saved', async () => {
    const conn = new FakeConnection()
    conn.snapshot = { ...conn.snapshot, host: '' }
    const save = vi.fn(async () => {
      throw new Error('full')
    })
    rememberHost(conn, { id: 'l1', host: '' }, { saveHost: save })
    conn.set({ host: 'X' })
    await Promise.resolve()
    expect(save).toHaveBeenCalledOnce()
  })
})

describe('deviceName', () => {
  it.each([
    ['ios', 'iPhone'],
    ['android', 'Android phone'],
    ['other', 'Phone'],
  ] as const)('names a %s device %s', (platform, name) => {
    expect(deviceName(platform)).toBe(name)
  })
})

describe('schedule', () => {
  it('runs the task later and can be cancelled', () => {
    vi.useFakeTimers()
    const task = vi.fn()
    const cancel = schedule(task, 100)
    const cancelled = vi.fn()
    schedule(cancelled, 100)()
    vi.advanceTimersByTime(100)
    expect(task).toHaveBeenCalledOnce()
    expect(cancelled).not.toHaveBeenCalled()
    cancel()
    vi.useRealTimers()
  })
})

describe('buildAppProps and notifications', () => {
  const TERM = 'AAAAAAAAAAAAAAAAAAAAAA'
  const ASK = 'BBBBBBBBBBBBBBBBBBBBBB'

  async function session(url: string, worker?: EventTarget) {
    const e = env({ url })
    if (worker) Object.defineProperty(e.win.navigator, 'serviceWorker', { value: worker })
    const identity = await generateIdentity()
    await openStore(e.indexedDB).save({
      deviceId: 'dev1',
      deviceKey: identity.privateKey,
      devicePublicKey: identity.publicKey,
      agentKey: identity.publicKey,
      credentialId: 'c',
      token: TOKEN,
    })
    const props = await buildAppProps(e.env)
    const services = props.startSession(props.laptops[0] as Laptop)
    return { e, services }
  }

  it('takes what a tap on a notification asked for out of the address', async () => {
    const { e, services } = await session(
      `https://paste.example.com/?term=${TERM}&ask=${ASK}&answer=allow`,
    )
    expect(services.intent?.get()).toEqual({ term: TERM, ask: ASK, answer: 'allow' })
    expect(e.replaceState).toHaveBeenCalledWith(null, '', '/')
    services.conn.stop()
  })

  it('takes a tap that reaches the open app through the service worker, and ignores other messages', async () => {
    const worker = new EventTarget()
    const { services } = await session('https://paste.example.com/', worker)
    expect(services.intent?.get()).toBeUndefined()
    worker.dispatchEvent(new MessageEvent('message', { data: 'hello' }))
    expect(services.intent?.get()).toBeUndefined()
    worker.dispatchEvent(
      new MessageEvent('message', { data: { copypasta: 'open', intent: { term: TERM } } }),
    )
    expect(services.intent?.get()).toEqual({ term: TERM })
    services.conn.stop()
  })

  it('has no push where the browser has none', async () => {
    const { services } = await session('https://paste.example.com/')
    expect(services.push?.supported()).toBe(false)
    expect(services.push?.permission()).toBe('denied')
    services.conn.stop()
  })
})
