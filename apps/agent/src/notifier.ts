import {
  DEFAULT_MODES,
  laptopTag,
  type PushKind,
  type PushModes,
  type PushSubscription,
} from '@copy-pasta/protocol'
import { errorCode, type Logger } from './log.ts'
import type { PushStore } from './pushstore.ts'
import type { DeviceStore } from './store.ts'
import type { Terminals } from './terminals.ts'
import { buildPush, type PushPost, pushEndpointAllowed, type Vapid } from './webpush.ts'

// Where a hook says it runs: a tmux pane of the copypasta socket (`%3`) or a terminal id.
export type TerminalRef = { pane: string } | { id: string }

export type PushPayload = {
  k: PushKind
  host: string
  // The laptop's public tag, so that a phone with several laptops opens the right one.
  laptop: string
  term: string | null
  label: string | null
  // The tool name only, never its input.
  tool?: string
  ask?: string
  quiet: boolean
}

type NotifierDeps = {
  vapid: Vapid
  store: PushStore
  post: PushPost
  devices: DeviceStore
  terminals: Terminals
  host: string
  // The agent's public key, which the phone has stored for this laptop.
  agentKey: Uint8Array
  // The wire name `zsh` is shown as `shell` on Linux and macOS, as the phone does.
  unixShell: string
  subject: string
  // Test builds only: a push address on the loopback over http.
  allowLocal?: boolean
  now(): number
  log: Logger
}

export type Notifier = {
  publicKey: string
  // Whether the laptop may post to this push address.
  accepts(endpoint: string): boolean
  info(deviceId: string): { on: boolean; modes: PushModes }
  subscribe(deviceId: string, sub: PushSubscription, modes: PushModes): Promise<void>
  setModes(deviceId: string, modes: PushModes): Promise<boolean>
  unsubscribe(deviceId: string): Promise<boolean>
  // The terminal a hook runs in, with the name the phone shows for it.
  locate(ref: TerminalRef | undefined): Promise<{ term: string | null; label: string | null }>
  // Sends to every device that wants this kind. Answers how many push services accepted it.
  notify(
    kind: PushKind,
    where: { term: string | null; label: string | null },
    extra?: { tool?: string; ask?: string },
  ): Promise<number>
}

const SHELL_NAMES = { powershell: 'PowerShell' } as const

export function createNotifier(deps: NotifierDeps): Notifier {
  const { vapid, store, post, devices, terminals, log } = deps
  const accepts = (endpoint: string) => pushEndpointAllowed(endpoint, deps.allowLocal === true)

  // One device that cannot be reached, or whose subscription is bad, must not stop the others.
  async function sendTo(id: string, kind: PushKind, payload: PushPayload): Promise<boolean> {
    try {
      const entry = store.get(id)
      if (!devices.get(id)) {
        await store.remove(id)
        return false
      }
      if (!entry || entry.modes[kind] === 'off') return false
      if (!accepts(entry.sub.endpoint)) return false
      const request = buildPush(
        vapid,
        entry.sub,
        { ...payload, quiet: entry.modes[kind] === 'quiet' },
        { now: deps.now(), subject: deps.subject, urgent: kind === 'needs' },
      )
      const status = await post(request)
      if (status === 404 || status === 410) {
        await store.remove(id)
        log('push.expired', { status })
        return false
      }
      if (status < 200 || status >= 300) {
        log('push.failed', { status })
        return false
      }
      return true
    } catch (error) {
      log('push.failed', { code: errorCode(error) })
      return false
    }
  }

  return {
    publicKey: vapid.publicKey,
    info(id) {
      const entry = store.get(id)
      return { on: entry !== undefined, modes: entry?.modes ?? DEFAULT_MODES }
    },
    accepts,
    subscribe: (id, sub, modes) => store.set(id, { sub, modes }),
    async setModes(id, modes) {
      const entry = store.get(id)
      if (!entry) return false
      await store.set(id, { ...entry, modes })
      return true
    },
    unsubscribe: (id) => store.remove(id),
    async locate(ref) {
      if (!ref) return { term: null, label: null }
      let id: string | undefined
      try {
        id = 'id' in ref ? ref.id : await terminals.paneSession(ref.pane)
      } catch (error) {
        log('push.locate_failed', { code: errorCode(error) })
      }
      const list = terminals.list()
      const index = list.findIndex((term) => term.id === id)
      const found = list[index]
      if (!found) return { term: null, label: null }
      const name = found.shell === 'zsh' ? deps.unixShell : SHELL_NAMES[found.shell]
      return { term: found.id, label: `${name} ${index + 1}` }
    },
    async notify(kind, where, extra = {}) {
      const laptop = await laptopTag(deps.agentKey)
      const payload: PushPayload = {
        k: kind,
        host: deps.host,
        laptop,
        ...where,
        ...extra,
        quiet: false,
      }
      const results = await Promise.all(store.ids().map((id) => sendTo(id, kind, payload)))
      return results.filter(Boolean).length
    },
  }
}
