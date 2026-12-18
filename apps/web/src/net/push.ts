import { fromBase64Url, toBase64Url } from '@copy-pasta/protocol'

export type PushPermission = 'granted' | 'denied' | 'default'
export type PushSub = { endpoint: string; p256dh: string; auth: string }

// What the app needs of the browser's push: ask for permission, subscribe with the laptop's key, and undo it.
// A browser keeps one subscription per service worker scope, and each laptop has its own key.
// So each laptop gets its own scope, `/l/<tag>/`, served by the same worker script; no page lives there.
export type BrowserPush = {
  supported(): boolean
  permission(): PushPermission
  request(): Promise<PushPermission>
  subscribe(key: string): Promise<PushSub>
  unsubscribe(): Promise<void>
}

type Registration = {
  active: { state: string; addEventListener(type: 'statechange', handler: () => void): void } | null
  waiting: Registration['active']
  installing: Registration['active']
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
  navigator: {
    serviceWorker?: { register(url: string, options: { scope: string }): Promise<Registration> }
  }
}

export function browserPush(env: PushEnv, tag: Promise<string>): BrowserPush {
  const { Notification } = env
  // The worker of this laptop's scope, once it is active, which a subscription needs.
  const ready = async (): Promise<Registration> => {
    const worker = env.navigator.serviceWorker
    if (!worker) throw new Error('no service worker')
    const registration = await worker.register('/sw.js', { scope: `/l/${await tag}/` })
    const pending = registration.active ?? registration.waiting ?? registration.installing
    if (pending && pending.state !== 'activated') {
      await new Promise<void>((resolve) =>
        pending.addEventListener('statechange', () => {
          if (pending.state === 'activated' || pending.state === 'redundant') resolve()
        }),
      )
    }
    return registration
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
      // A subscription of this laptop's scope made for another key, such as before its key was made again, would be refused.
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
