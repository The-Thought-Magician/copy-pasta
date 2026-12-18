import { generateIdentity, laptopTag } from '@copy-pasta/protocol'
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser'
import { detectPlatform, isStandalone, type Platform, takePairingCode } from './boot.ts'
import { createCamera, decodeQr } from './camera.ts'
import { createIntentStore, intentFromMessage, takeIntent } from './intent.ts'
import { type Connection, createConnection } from './net/connection.ts'
import { browserDirectDeps, pathsHolder, startDirect } from './net/direct.ts'
import { startPairing } from './net/pairing.ts'
import { createPasskeys } from './net/passkey.ts'
import { browserPush } from './net/push.ts'
import { createTransfers } from './net/transfers.ts'
import { webSocketTransport } from './net/transport.ts'
import { browserWake } from './net/wake.ts'
import { browserSaveDeps, saveBlob } from './save.ts'
import { openShareStore } from './share.ts'
import { type Laptop, openStore, requestPersistence, type Store } from './storage.ts'
import { createXterm } from './terminal/xterm.ts'
import type { App } from './ui/App.tsx'
import { browserViewport } from './viewport.ts'

export type Env = {
  window: Window & typeof globalThis
  indexedDB: IDBFactory
  WebSocket: typeof WebSocket
}

export function schedule(task: () => void, ms: number): () => void {
  const timer = setTimeout(task, ms)
  return () => clearTimeout(timer)
}

export function deviceName(platform: Platform): string {
  if (platform === 'ios') return 'iPhone'
  return platform === 'android' ? 'Android phone' : 'Phone'
}

// A token the laptop hands out is kept for that laptop only.
// The stored credentials of one laptop, read fresh so a refreshed token is used.
export const laptopCredentials = (store: Pick<Store, 'list'>, id: string) => ({
  load: async () => (await store.list()).laptops.find((entry) => entry.id === id)?.credentials,
})

export const tokenSaver = (store: Pick<Store, 'saveToken'>, id: string) => (token: string) =>
  store.saveToken(id, token)

// The laptop's own name is kept so the switcher can name it while it is not the one in use.
export function rememberHost(
  conn: Pick<Connection, 'subscribe' | 'getSnapshot'>,
  laptop: Pick<Laptop, 'id' | 'host'>,
  store: Pick<Store, 'saveHost'>,
): void {
  let remembered = laptop.host
  conn.subscribe(() => {
    const { host } = conn.getSnapshot()
    if (host === '' || host === remembered) return
    remembered = host
    store.saveHost(laptop.id, host).catch(() => {})
  })
}

export async function buildAppProps(env: Env): Promise<Parameters<typeof App>[0]> {
  const win = env.window
  const nav = win.navigator
  const store = openStore(env.indexedDB)
  const shares = openShareStore(env.indexedDB)
  void requestPersistence(nav.storage)
  const initialCode = takePairingCode(win.location, win.history)
  const intent = createIntentStore(takeIntent(win.location, win.history))
  nav.serviceWorker?.addEventListener('message', (event) => {
    const opened = intentFromMessage(event.data)
    if (opened) intent.set(opened)
  })
  const pushFor = (laptop: Laptop) =>
    browserPush(
      { Notification: win.Notification, PushManager: win.PushManager, navigator: nav },
      laptopTag(laptop.credentials.agentKey),
    )
  const platform = detectPlatform(nav.userAgent)
  const protocol = win.location.protocol === 'https:' ? 'wss' : 'ws'
  const open = webSocketTransport(`${protocol}://${win.location.host}/api/ws`, env.WebSocket)
  const passkeys = createPasskeys(
    { supported: browserSupportsWebAuthn, startRegistration, startAuthentication },
    win.location.hostname,
  )
  const clipboard = {
    readText: () =>
      nav.clipboard ? nav.clipboard.readText() : Promise.reject(new Error('no clipboard')),
    writeText: (text: string) =>
      nav.clipboard ? nav.clipboard.writeText(text) : Promise.reject(new Error('no clipboard')),
  }

  const { laptops, selected } = await store.list()
  // A share the browser could not be read back is the same as none.
  const share = await shares.load(Date.now()).catch(() => undefined)

  return {
    standalone: isStandalone(win),
    platform,
    initialCode,
    laptops,
    selectedId: selected,
    share,
    now: Date.now,
    intent,
    tagOf: (laptop) => laptopTag(laptop.credentials.agentKey),
    camera: createCamera({ mediaDevices: nav.mediaDevices, decode: decodeQr, doc: win.document }),
    pair: (text, onCode) =>
      startPairing(text, {
        now: Date.now,
        open,
        passkeys,
        store,
        schedule,
        origin: win.location.origin,
        deviceName: deviceName(platform),
        generateIdentity,
        onCode,
      }),
    loadLaptops: () => store.list(),
    select: (id) => store.select(id),
    clearShare: () => shares.clear().catch(() => {}),
    startSession(laptop: Laptop) {
      const framePaths = pathsHolder()
      const conn = createConnection({
        credentials: laptop.credentials,
        open,
        passkeys,
        saveToken: tokenSaver(store, laptop.id),
        schedule,
        random: Math.random,
        now: Date.now,
        wake: browserWake(win, win.document, Date.now),
        onPaths: framePaths.set,
      })
      startDirect({
        conn,
        paths: framePaths.get,
        schedule,
        ...browserDirectDeps(win, laptopCredentials(store, laptop.id), laptop.credentials.token),
      })
      rememberHost(conn, laptop, store)
      const saveDeps = browserSaveDeps(
        win.document,
        {
          canShare: (data) => nav.canShare?.(data) ?? false,
          share: (data) => nav.share(data),
        },
        win.URL,
        (task) => void schedule(task, 10_000),
      )
      return {
        conn,
        transfers: createTransfers({ send: conn.send }),
        save: (blob, name) => saveBlob(blob, name, saveDeps),
        createTerminal: createXterm,
        viewport: browserViewport(win),
        clipboard,
        commands: {
          load: () => store.loadCommands(laptop.id),
          save: (commands) => store.saveCommands(laptop.id, commands),
        },
        schedule,
        push: pushFor(laptop),
        intent,
      }
    },
    forget: (id) => store.remove(id),
  }
}
