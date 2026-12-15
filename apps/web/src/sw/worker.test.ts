import { describe, expect, it, vi } from 'vitest'
import { installWorker } from './worker.ts'

type Handler = (event: never) => void

function setup(
  options: { cached?: Record<string, string>; networkFails?: boolean; oldCaches?: string[] } = {},
) {
  const handlers = new Map<string, Handler>()
  const store = new Map<string, Map<string, string>>()
  const names = options.oldCaches ?? []
  for (const name of names) store.set(name, new Map())
  const cacheFor = (name: string) => {
    let cache = store.get(name)
    if (!cache) {
      cache = new Map(Object.entries(options.cached ?? {}))
      store.set(name, cache)
    }
    return {
      addAll: vi.fn(async (urls: string[]) => {
        for (const url of urls) cache.set(url, `cached:${url}`)
      }),
      match: vi.fn(async (request: string | { url: string }) => {
        const key = typeof request === 'string' ? request : new URL(request.url).pathname
        const body = cache.get(key)
        return body === undefined ? undefined : new Response(body)
      }),
    }
  }
  const fetchMock = vi.fn(async (request: { url: string }) => {
    if (options.networkFails) throw new TypeError('offline')
    return new Response(`network:${new URL(request.url).pathname}`)
  })
  const scope = {
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
    skipWaiting: vi.fn(async () => {}),
    clients: { claim: vi.fn(async () => {}) },
    caches: {
      open: async (name: string) => cacheFor(name),
      keys: async () => [...store.keys()],
      delete: vi.fn(async (name: string) => store.delete(name)),
      match: async (request: { url: string }) => {
        for (const cache of store.values()) {
          const body = cache.get(new URL(request.url).pathname)
          if (body !== undefined) return new Response(body)
        }
        return undefined
      },
    },
    fetch: fetchMock,
    location: { origin: 'https://paste.example.com' },
  }
  installWorker(scope, { version: 'v7', shell: ['/', '/assets/app.js'] })
  const waitFor = async (type: string) => {
    let pending: Promise<unknown> | undefined
    handlers.get(type)?.({ waitUntil: (p: Promise<unknown>) => (pending = p) } as never)
    await pending
  }
  const request = (url: string, init: { method?: string; mode?: string } = {}) => {
    let response: Promise<Response> | undefined
    const event = {
      request: {
        url: `https://paste.example.com${url}`,
        method: init.method ?? 'GET',
        mode: init.mode ?? 'no-cors',
      },
      respondWith: (p: Promise<Response>) => (response = p),
    }
    handlers.get('fetch')?.(event as never)
    return response
  }
  return { scope, store, waitFor, request, fetchMock, handlers }
}

const text = async (response: Promise<Response> | undefined) => (await response)?.text()

describe('installWorker', () => {
  it('listens for install, activate and fetch', () => {
    const { handlers } = setup()
    expect([...handlers.keys()].sort()).toEqual(['activate', 'fetch', 'install'])
  })

  it('caches the app shell and takes over at once', async () => {
    const { scope, store, waitFor } = setup()
    await waitFor('install')
    expect(scope.skipWaiting).toHaveBeenCalled()
    expect([...(store.get('copy-pasta-v7')?.keys() ?? [])]).toEqual(['/', '/assets/app.js'])
  })

  it('deletes older caches and claims its clients', async () => {
    const { scope, store, waitFor } = setup({ oldCaches: ['copy-pasta-v6', 'other-app'] })
    await waitFor('install')
    await waitFor('activate')
    expect(scope.clients.claim).toHaveBeenCalled()
    expect([...store.keys()].sort()).toEqual(['copy-pasta-v7', 'other-app'])
  })

  it('answers precached files from the cache', async () => {
    const { waitFor, request, fetchMock } = setup()
    await waitFor('install')
    expect(await text(request('/assets/app.js'))).toBe('cached:/assets/app.js')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('tries the network first for a page, and falls back to the shell when offline', async () => {
    const online = setup()
    await online.waitFor('install')
    expect(await text(online.request('/', { mode: 'navigate' }))).toBe('network:/')
    const offline = setup({ networkFails: true })
    await offline.waitFor('install')
    expect(await text(offline.request('/pair', { mode: 'navigate' }))).toBe('cached:/')
  })

  it('fails the page plainly when offline with nothing cached', async () => {
    const { request } = setup({ networkFails: true })
    expect((await request('/', { mode: 'navigate' }))?.type).toBe('error')
  })

  it('never touches API traffic, other methods or other origins', async () => {
    const { waitFor, request, handlers } = setup()
    await waitFor('install')
    expect(request('/api/ws')).toBeUndefined()
    expect(request('/api/anything', { mode: 'navigate' })).toBeUndefined()
    expect(request('/assets/app.js', { method: 'POST' })).toBeUndefined()
    let other: unknown
    handlers.get('fetch')?.({
      request: { url: 'https://evil.example/x.js', method: 'GET', mode: 'no-cors' },
      respondWith: (p: unknown) => (other = p),
    } as never)
    expect(other).toBeUndefined()
  })

  it('fetches an uncached file from the network without storing it', async () => {
    const { waitFor, request, store } = setup()
    await waitFor('install')
    expect(await text(request('/favicon.ico'))).toBe('network:/favicon.ico')
    expect(store.get('copy-pasta-v7')?.has('/favicon.ico')).toBe(false)
  })
})
