import { SHARE_PATH, type Shared, sharedFromForm } from '../share.ts'

type Respondable = {
  request: {
    url: string
    method: string
    mode: string
    headers: { get(name: string): string | null }
    formData(): Promise<FormData>
  }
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

export type WorkerOptions = {
  version: string
  shell: string[]
  // Where a share from the phone's share menu waits for the app to open.
  shares: { put(item: Shared): Promise<void> }
  now(): number
}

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
    if (
      event.request.method === 'POST' &&
      url.origin === scope.location.origin &&
      url.pathname === SHARE_PATH
    ) {
      // A share from the phone's share menu is a navigation with no web page behind it, so the browser marks it `none`
      // (or sends no mark, in an older browser). A form on another site is `cross-site` or `same-site` and is refused,
      // so that no page can plant a share. This reading of Fetch Metadata is not tested on every phone.
      const site = event.request.headers.get('Sec-Fetch-Site')
      const fromPage = site === 'cross-site' || site === 'same-site'
      // The share is kept on the phone and the app opens; a share that cannot be kept opens the app with nothing to send.
      const read: Promise<FormData | undefined> = fromPage
        ? Promise.resolve(undefined)
        : event.request.formData()
      event.respondWith(
        read
          .then((form) => form && sharedFromForm(form, options.now()))
          .then((item) => item && options.shares.put(item))
          .catch(() => undefined)
          .then(() => Response.redirect(`${scope.location.origin}/`, 303)),
      )
      return
    }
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
