import { describe, expect, it, vi } from 'vitest'
import type { Shared } from '../share.ts'
import { installWorker } from './worker.ts'

type Handler = (event: never) => void

function setup(
  options: {
    cached?: Record<string, string>
    networkFails?: boolean
    oldCaches?: string[]
    keepFails?: boolean
  } = {},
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
  const kept: Shared[] = []
  const shares = {
    put: vi.fn(async (item: Shared) => {
      if (options.keepFails) throw new Error('full')
      kept.push(item)
    }),
  }
  installWorker(scope, {
    version: 'v7',
    shell: ['/', '/assets/app.js'],
    shares,
    now: () => 42,
  })
  const waitFor = async (type: string) => {
    let pending: Promise<unknown> | undefined
    handlers.get(type)?.({ waitUntil: (p: Promise<unknown>) => (pending = p) } as never)
    await pending
  }
  const request = (
    url: string,
    init: {
      method?: string
      mode?: string
      site?: string
      form?: () => Promise<FormData>
    } = {},
  ) => {
    let response: Promise<Response> | undefined
    const event = {
      request: {
        url: `https://paste.example.com${url}`,
        method: init.method ?? 'GET',
        mode: init.mode ?? 'no-cors',
        headers: {
          get: (name: string) => (name === 'Sec-Fetch-Site' ? (init.site ?? null) : null),
        },
        formData: init.form ?? (async () => new FormData()),
      },
      respondWith: (p: Promise<Response>) => (response = p),
    }
    handlers.get('fetch')?.(event as never)
    return response
  }
  return { scope, store, waitFor, request, fetchMock, handlers, kept, shares }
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

  describe('a share from the phone share menu', () => {
    const form = () => {
      const data = new FormData()
      data.set('text', 'hello')
      data.append('files', new File(['x'], 'x.txt'))
      return async () => data
    }

    it('keeps the item and sends the page to the app, never to the network', async () => {
      const { request, kept, fetchMock } = setup()
      const response = await request('/share', { method: 'POST', form: form() })
      expect(response?.status).toBe(303)
      expect(response?.headers.get('Location')).toBe('https://paste.example.com/')
      expect(kept).toHaveLength(1)
      expect(kept[0]).toMatchObject({ text: 'hello', at: 42 })
      expect(kept[0]?.files[0]?.name).toBe('x.txt')
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('keeps a share from the share menu, which has no site behind it', async () => {
      for (const site of ['none', 'same-origin', undefined]) {
        const { request, kept } = setup()
        await request('/share', { method: 'POST', form: form(), ...(site ? { site } : {}) })
        expect(kept).toHaveLength(1)
      }
    })

    it('refuses a form posted by a web page on another site, and still opens the app', async () => {
      for (const site of ['cross-site', 'same-site']) {
        const { request, kept, shares } = setup()
        const response = await request('/share', { method: 'POST', form: form(), site })
        expect(response?.status).toBe(303)
        expect(shares.put).not.toHaveBeenCalled()
        expect(kept).toHaveLength(0)
      }
    })

    it('opens the app even when the share held nothing, or could not be read or kept', async () => {
      const empty = setup()
      expect((await empty.request('/share', { method: 'POST' }))?.status).toBe(303)
      expect(empty.shares.put).not.toHaveBeenCalled()
      const unreadable = setup()
      const bad = await unreadable.request('/share', {
        method: 'POST',
        form: async () => {
          throw new TypeError('bad body')
        },
      })
      expect(bad?.status).toBe(303)
      const full = setup({ keepFails: true })
      expect((await full.request('/share', { method: 'POST', form: form() }))?.status).toBe(303)
    })

    it('answers only a POST to the share address on its own origin', () => {
      const { request, handlers } = setup()
      expect(request('/share', { method: 'GET', mode: 'navigate' })).toBeDefined()
      expect(request('/elsewhere', { method: 'POST' })).toBeUndefined()
      let other: unknown
      handlers.get('fetch')?.({
        request: { url: 'https://evil.example/share', method: 'POST', mode: 'navigate' },
        respondWith: (p: unknown) => (other = p),
      } as never)
      expect(other).toBeUndefined()
    })
  })
})
