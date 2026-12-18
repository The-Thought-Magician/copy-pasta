// The `push` and `notificationclick` handlers. Kept apart from the cache logic of worker.ts.
// The text of a notification is fixed here; the push carries only a kind, the laptop name, a terminal name and a tool name.

type PushKind = 'needs' | 'done' | 'command'

type Parsed = {
  kind: PushKind | undefined
  host: string
  term: string | undefined
  label: string | undefined
  tool: string | undefined
  ask: string | undefined
  laptop: string | undefined
  quiet: boolean
}

type ClientLike = {
  focus(): Promise<unknown>
  postMessage(message: unknown): void
}

export type NotifyScope = {
  addEventListener(type: string, handler: (event: never) => void): void
  registration: {
    showNotification(title: string, options: Record<string, unknown>): Promise<void>
  }
  clients: {
    matchAll(options: { type: 'window'; includeUncontrolled: boolean }): Promise<ClientLike[]>
    openWindow(url: string): Promise<unknown>
  }
}

type PushEventLike = {
  data: { json(): unknown } | null
  waitUntil(work: Promise<unknown>): void
}

type ClickEventLike = {
  action: string
  notification: { close(): void; data: unknown }
  waitUntil(work: Promise<unknown>): void
}

const TITLES: Record<PushKind, string> = {
  needs: 'Claude Code needs you on',
  done: 'Claude Code finished on',
  command: 'A command finished on',
}
const KINDS = Object.keys(TITLES)
const ID = /^[A-Za-z0-9_-]{22}$/
const TAG = /^[0-9a-f]{8}$/

function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined
}

function parse(data: unknown): Parsed {
  const value = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>
  const id = (field: unknown) => (typeof field === 'string' && ID.test(field) ? field : undefined)
  return {
    kind: KINDS.includes(value.k as string) ? (value.k as PushKind) : undefined,
    host: text(value.host, 64) ?? 'your laptop',
    term: id(value.term),
    label: text(value.label, 64),
    tool: text(value.tool, 64),
    ask: id(value.ask),
    laptop: typeof value.laptop === 'string' && TAG.test(value.laptop) ? value.laptop : undefined,
    quiet: value.quiet === true,
  }
}

function readJson(event: PushEventLike): unknown {
  try {
    return event.data?.json()
  } catch {
    return undefined
  }
}

// Shows what a push says. A push the app cannot read still shows a notice, as browsers insist.
export function showPush(scope: NotifyScope, event: PushEventLike): void {
  const push = parse(readJson(event))
  const title = push.kind ? `${TITLES[push.kind]} ${push.host}` : `Message from ${push.host}`
  const body = push.ask && push.tool ? `Wants to use ${push.tool}` : undefined
  const place = push.label
  const options: Record<string, unknown> = {
    body: [body, place].filter(Boolean).join(' · '),
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: push.ask ? `ask-${push.ask}` : `${push.kind ?? 'other'}-${push.term ?? 'any'}`,
    renotify: true,
    silent: push.quiet,
    data: { term: push.term, ask: push.ask, laptop: push.laptop },
    // Approve and Deny only open the app, which asks for the passkey before anything is sent.
    actions: push.ask
      ? [
          { action: 'allow', title: 'Approve' },
          { action: 'deny', title: 'Deny' },
        ]
      : [],
  }
  event.waitUntil(scope.registration.showNotification(title, options))
}

function addressOf(intent: Record<string, string>): string {
  const query = new URLSearchParams(intent).toString()
  return query ? `/?${query}` : '/'
}

// Opens the app on what the notification was about. A running app is told, so that it keeps its connection.
export function openFromNotification(scope: NotifyScope, event: ClickEventLike): void {
  event.notification.close()
  const data = (event.notification.data ?? {}) as { term?: string; ask?: string; laptop?: string }
  const intent: Record<string, string> = {}
  if (data.laptop && TAG.test(data.laptop)) intent.laptop = data.laptop
  if (data.term && ID.test(data.term)) intent.term = data.term
  if (data.ask && ID.test(data.ask)) {
    intent.ask = data.ask
    if (event.action === 'allow' || event.action === 'deny') intent.answer = event.action
  }
  event.waitUntil(
    scope.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
      const open = windows[0]
      if (!open) return scope.clients.openWindow(addressOf(intent))
      await open.focus()
      open.postMessage({ copypasta: 'open', intent })
    }),
  )
}

export function installNotifications(scope: NotifyScope): void {
  scope.addEventListener('push', (event: PushEventLike) => showPush(scope, event))
  scope.addEventListener('notificationclick', (event: ClickEventLike) =>
    openFromNotification(scope, event),
  )
}
