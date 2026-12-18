import { generateIdentity } from '@copy-pasta/protocol'
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser'
import { detectPlatform, isStandalone, type Platform, takePairingCode } from './boot.ts'
import { createCamera, decodeQr } from './camera.ts'
import { createIntentStore, intentFromMessage, takeIntent } from './intent.ts'
import { createConnection } from './net/connection.ts'
import { browserDirectDeps, pathsHolder, startDirect } from './net/direct.ts'
import { startPairing } from './net/pairing.ts'
import { createPasskeys } from './net/passkey.ts'
import { browserPush } from './net/push.ts'
import { createTransfers } from './net/transfers.ts'
import { webSocketTransport } from './net/transport.ts'
import { browserWake } from './net/wake.ts'
import { browserSaveDeps, saveBlob } from './save.ts'
import { type Credentials, openStore, requestPersistence } from './storage.ts'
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

export async function buildAppProps(env: Env): Promise<Parameters<typeof App>[0]> {
  const win = env.window
  const nav = win.navigator
  const store = openStore(env.indexedDB)
  void requestPersistence(nav.storage)
  const initialCode = takePairingCode(win.location, win.history)
  const intent = createIntentStore(takeIntent(win.location, win.history))
  nav.serviceWorker?.addEventListener('message', (event) => {
    const opened = intentFromMessage(event.data)
    if (opened) intent.set(opened)
  })
  const push = browserPush({
    Notification: win.Notification,
    PushManager: win.PushManager,
    navigator: nav,
  })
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

  return {
    standalone: isStandalone(win),
    platform,
    initialCode,
    credentials: await store.load(),
    camera: createCamera({ mediaDevices: nav.mediaDevices, decode: decodeQr, doc: win.document }),
    pair: (text, onCode) =>
      startPairing(text, {
        now: Date.now,
        open,
        passkeys,
        store,
        schedule,
        deviceName: deviceName(platform),
        generateIdentity,
        onCode,
      }),
    loadCredentials: () => store.load(),
    startSession(credentials: Credentials) {
      const framePaths = pathsHolder()
      const conn = createConnection({
        credentials,
        open,
        passkeys,
        saveToken: store.saveToken,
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
        ...browserDirectDeps(win, store, credentials.token),
      })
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
        schedule,
        push,
        intent,
      }
    },
    forget: () => store.clear(),
  }
}
