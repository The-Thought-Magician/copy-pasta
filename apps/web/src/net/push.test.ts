import { fromBase64Url, toBase64Url } from '@copy-pasta/protocol'
import { describe, expect, it, vi } from 'vitest'
import { browserPush, type PushEnv } from './push.ts'

function setup(
  options: {
    keys?: boolean
    existing?: boolean
    noWorker?: boolean
    noApi?: boolean
    state?: 'installing' | 'redundant'
  } = {},
) {
  const unsubscribed = vi.fn(async () => true)
  const subscribe = vi.fn(
    async (_options: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }) => ({
      endpoint: 'https://push.example.com/x',
      getKey: (name: 'p256dh' | 'auth') =>
        options.keys === false ? null : new Uint8Array(name === 'auth' ? 16 : 65).fill(5).buffer,
      unsubscribe: unsubscribed,
    }),
  )
  const getSubscription = vi.fn(async () =>
    options.existing ? { endpoint: 'old', getKey: () => null, unsubscribe: unsubscribed } : null,
  )
  const listeners: (() => void)[] = []
  const worker = {
    state: options.state ? 'installing' : 'activated',
    addEventListener: (_type: 'statechange', handler: () => void) => listeners.push(handler),
  }
  const finish = (state: string) => {
    worker.state = state
    for (const handler of listeners) handler()
  }
  const pushManager = { getSubscription, subscribe }
  const register = vi.fn(async (_url: string, _options: { scope: string }) => ({
    active: options.state ? null : worker,
    waiting: null,
    installing: options.state ? worker : null,
    pushManager,
  }))
  const notification = {
    permission: 'default' as const,
    requestPermission: vi.fn(async () => 'granted' as const),
  }
  const env: PushEnv = {
    ...(options.noApi ? {} : { Notification: notification, PushManager: class {} }),
    navigator: options.noWorker ? {} : { serviceWorker: { register } },
  }
  return {
    push: browserPush(env, Promise.resolve('ab12cd34')),
    subscribe,
    unsubscribed,
    notification,
    register,
    finish,
    listeners,
  }
}

describe('browserPush', () => {
  it('is supported with notifications, push and a service worker', () => {
    expect(setup().push.supported()).toBe(true)
    expect(setup({ noApi: true }).push.supported()).toBe(false)
    expect(setup({ noWorker: true }).push.supported()).toBe(false)
  })

  it('asks for permission', async () => {
    const { push, notification } = setup()
    expect(push.permission()).toBe('default')
    expect(await push.request()).toBe('granted')
    expect(notification.requestPermission).toHaveBeenCalled()
  })

  it('answers denied where there is no Notification', async () => {
    const { push } = setup({ noApi: true })
    expect(push.permission()).toBe('denied')
    expect(await push.request()).toBe('denied')
  })

  it('subscribes with the laptop key and gives the keys as base64url', async () => {
    const { push, subscribe } = setup()
    const key = toBase64Url(new Uint8Array(65).fill(4))
    const sub = await push.subscribe(key)
    expect(subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: fromBase64Url(key),
    })
    expect(sub).toEqual({
      endpoint: 'https://push.example.com/x',
      p256dh: toBase64Url(new Uint8Array(65).fill(5)),
      auth: toBase64Url(new Uint8Array(16).fill(5)),
    })
  })

  it('drops an older subscription first, which may be for another key', async () => {
    const { push, unsubscribed } = setup({ existing: true })
    await push.subscribe(toBase64Url(new Uint8Array(65)))
    expect(unsubscribed).toHaveBeenCalledOnce()
  })

  it('fails when the push service gives no keys', async () => {
    const { push } = setup({ keys: false })
    await expect(push.subscribe(toBase64Url(new Uint8Array(65)))).rejects.toThrow('no keys')
  })

  it('unsubscribes, and has nothing to do without a subscription', async () => {
    const withOne = setup({ existing: true })
    await withOne.push.unsubscribe()
    expect(withOne.unsubscribed).toHaveBeenCalledOnce()
    const none = setup()
    await none.push.unsubscribe()
    expect(none.unsubscribed).not.toHaveBeenCalled()
  })

  it('fails to subscribe without a service worker', async () => {
    const { push } = setup({ noWorker: true })
    await expect(push.subscribe('x')).rejects.toThrow('no service worker')
  })

  it('uses a scope of its own for each laptop, so that laptops do not end each other', async () => {
    const { push, register } = setup()
    await push.subscribe(toBase64Url(new Uint8Array(65)))
    await push.unsubscribe()
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/l/ab12cd34/' })
  })

  it('waits for the worker of the scope to be active before it subscribes', async () => {
    const { push, subscribe, finish, listeners } = setup({ state: 'installing' })
    const done = push.subscribe(toBase64Url(new Uint8Array(65)))
    await vi.waitFor(() => expect(listeners).toHaveLength(1))
    expect(subscribe).not.toHaveBeenCalled()
    finish('installing')
    finish('activated')
    await done
    expect(subscribe).toHaveBeenCalledOnce()
  })

  it('stops waiting when the worker becomes redundant', async () => {
    const { push, finish, listeners } = setup({ state: 'installing' })
    const done = push.unsubscribe()
    await vi.waitFor(() => expect(listeners).toHaveLength(1))
    finish('redundant')
    await done
  })
})
