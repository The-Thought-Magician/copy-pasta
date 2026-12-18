import { fromBase64Url, toBase64Url } from '@copy-pasta/protocol'

export type PushPermission = 'granted' | 'denied' | 'default'
export type PushSub = { endpoint: string; p256dh: string; auth: string }

// What the app needs of the browser's push: ask for permission, subscribe with the laptop's key, and undo it.
export type BrowserPush = {
  supported(): boolean
  permission(): PushPermission
  request(): Promise<PushPermission>
  subscribe(key: string): Promise<PushSub>
  unsubscribe(): Promise<void>
}

type Registration = {
  pushManager: {
    getSubscription(): Promise<SubscriptionLike | null>
    subscribe(options: {
      userVisibleOnly: boolean
      applicationServerKey: Uint8Array<ArrayBuffer>
    }): Promise<SubscriptionLike>
  }
}

type SubscriptionLike = {
  endpoint: string
  getKey(name: 'p256dh' | 'auth'): ArrayBuffer | null
  unsubscribe(): Promise<boolean>
}

export type PushEnv = {
  Notification?: { permission: PushPermission; requestPermission(): Promise<PushPermission> }
  PushManager?: unknown
  navigator: { serviceWorker?: { ready: Promise<Registration> } }
}

export function browserPush(env: PushEnv): BrowserPush {
  const { Notification } = env
  const ready = () => {
    const worker = env.navigator.serviceWorker
    if (!worker) throw new Error('no service worker')
    return worker.ready
  }

  async function drop(): Promise<void> {
    const found = await (await ready()).pushManager.getSubscription()
    await found?.unsubscribe()
  }

  return {
    supported: () =>
      Notification !== undefined &&
      env.PushManager !== undefined &&
      env.navigator.serviceWorker !== undefined,
    permission: () => Notification?.permission ?? 'denied',
    request: async () => (await Notification?.requestPermission()) ?? 'denied',
    async subscribe(key) {
      // A subscription made for another key, such as before the laptop's key was made again, would be refused.
      await drop()
      const made = await (await ready()).pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: fromBase64Url(key),
      })
      const p256dh = made.getKey('p256dh')
      const auth = made.getKey('auth')
      if (!p256dh || !auth) throw new Error('the push service gave no keys')
      return {
        endpoint: made.endpoint,
        p256dh: toBase64Url(new Uint8Array(p256dh)),
        auth: toBase64Url(new Uint8Array(auth)),
      }
    },
    unsubscribe: drop,
  }
}
