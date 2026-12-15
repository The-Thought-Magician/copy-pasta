type Respondable = {
  request: { url: string; method: string; mode: string }
  respondWith(response: Promise<Response>): void
}

type Waitable = { waitUntil(work: Promise<unknown>): void }

type CacheLike = { addAll(urls: string[]): Promise<void> }

export type WorkerScope = {
  addEventListener(type: string, handler: (event: never) => void): void
  skipWaiting(): Promise<void>
  clients: { claim(): Promise<void> }
  caches: {
    open(name: string): Promise<CacheLike>
    keys(): Promise<string[]>
    delete(name: string): Promise<boolean>
    match(request: { url: string }): Promise<Response | undefined>
  }
  fetch(request: { url: string }): Promise<Response>
  location: { origin: string }
}

export type WorkerOptions = { version: string; shell: string[] }

const PREFIX = 'copy-pasta-'

// Only the app shell is cached; API traffic is never touched.
export function installWorker(scope: WorkerScope, options: WorkerOptions): void {
  const name = `${PREFIX}${options.version}`

  scope.addEventListener('install', (event: Waitable) => {
    event.waitUntil(
      scope.caches
        .open(name)
        .then((cache) => cache.addAll(options.shell))
        .then(() => scope.skipWaiting()),
    )
  })

  scope.addEventListener('activate', (event: Waitable) => {
    event.waitUntil(
      scope.caches
        .keys()
        .then((names) =>
          Promise.all(
            names
              .filter((n) => n.startsWith(PREFIX) && n !== name)
              .map((n) => scope.caches.delete(n)),
          ),
        )
        .then(() => scope.clients.claim()),
    )
  })

  scope.addEventListener('fetch', (event: Respondable) => {
    const url = new URL(event.request.url)
    if (event.request.method !== 'GET' || url.origin !== scope.location.origin) return
    if (url.pathname.startsWith('/api/')) return
    if (event.request.mode === 'navigate') {
      event.respondWith(
        scope.fetch(event.request).catch(async () => {
          const shell = await scope.caches.match({ url: `${scope.location.origin}/` })
          return shell ?? Response.error()
        }),
      )
      return
    }
    event.respondWith(
      scope.caches.match(event.request).then((hit) => hit ?? scope.fetch(event.request)),
    )
  })
}
