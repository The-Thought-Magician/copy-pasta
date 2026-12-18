import { generateKeyPairSync } from 'node:crypto'
import { DEFAULT_MODES, laptopTag, type PushModes, toBase64Url } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { FakeTerminals } from '../test/fakes.ts'
import { decrypt, phone } from '../test/webpush.ts'
import { makeLogger } from './log.ts'
import { createNotifier } from './notifier.ts'
import { memoryPushStore } from './pushstore.ts'
import type { Device, DeviceStore } from './store.ts'
import type { PushRequest, Vapid } from './webpush.ts'

const A = 'AAAAAAAAAAAAAAAAAAAAAA'
const B = 'BBBBBBBBBBBBBBBBBBBBBB'

async function setup(
  options: {
    os?: 'zsh' | 'shell'
    status?: number | ((url: string) => number)
    allowLocal?: boolean
  } = {},
) {
  const store = memoryPushStore()
  const terminals = new FakeTerminals()
  terminals.terms = [
    { id: A, shell: 'zsh' },
    { id: B, shell: 'powershell' },
  ]
  const known = new Map<string, Device>([
    ['dev-1', { id: 'dev-1', name: 'Pixel' } as Device],
    ['dev-2', { id: 'dev-2', name: 'Tablet' } as Device],
  ])
  const devices = { get: (id: string) => known.get(id) } as DeviceStore
  const posted: PushRequest[] = []
  const lines: string[] = []
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const vapid: Vapid = { publicKey: 'PUBLIC', privateKey }
  const notifier = createNotifier({
    vapid,
    store,
    post: async (request) => {
      posted.push(request)
      const { status = 201 } = options
      return typeof status === 'function' ? status(request.url) : status
    },
    devices,
    terminals,
    host: 'LAPTOP-EXAMPLE',
    agentKey: AGENT_KEY,
    unixShell: options.os ?? 'zsh',
    subject: 'https://paste.example.com',
    ...(options.allowLocal ? { allowLocal: true } : {}),
    now: () => 1_700_000_000_000,
    log: makeLogger((line) => lines.push(line)),
  })
  return { notifier, store, terminals, posted, lines, known }
}

const modes = (change: Partial<PushModes>): PushModes => ({ ...DEFAULT_MODES, ...change })

const AGENT_KEY = new Uint8Array([4, 9, 8, 7, 6])

describe('subscriptions', () => {
  it('turns on, changes the kinds and turns off, per device', async () => {
    const { notifier } = await setup()
    expect(notifier.publicKey).toBe('PUBLIC')
    expect(notifier.info('dev-1')).toEqual({ on: false, modes: DEFAULT_MODES })
    await notifier.subscribe(
      'dev-1',
      { ...phone().sub, endpoint: 'https://push.example.com/1' },
      modes({ done: 'quiet' }),
    )
    expect(notifier.info('dev-1')).toEqual({ on: true, modes: modes({ done: 'quiet' }) })
    expect(await notifier.setModes('dev-1', modes({ done: 'off' }))).toBe(true)
    expect(notifier.info('dev-1').modes.done).toBe('off')
    expect(await notifier.setModes('dev-2', DEFAULT_MODES)).toBe(false)
    expect(await notifier.unsubscribe('dev-1')).toBe(true)
    expect(notifier.info('dev-1').on).toBe(false)
  })
})

describe('locate', () => {
  it('accepts only public https addresses, and loopback http only in a test build', async () => {
    const strict = (await setup()).notifier
    const test = (await setup({ allowLocal: true })).notifier
    expect(strict.accepts('https://push.example.com/1')).toBe(true)
    for (const bad of [
      'http://push.example.com/1',
      'http://127.0.0.1:9/x',
      'http://localhost:9/x',
      'https://localhost/x',
      'https://127.0.0.1/x',
      'https://10.0.0.5/x',
      'https://192.168.1.2/x',
      'https://172.20.0.1/x',
      'https://169.254.169.254/x',
      'https://100.64.0.1/x',
      'https://[::1]/x',
      'https://printer/x',
      'https://nas.local/x',
      'https://a.internal/x',
      'https://user:pw@push.example.com/x',
      'not a url',
    ]) {
      expect(strict.accepts(bad), bad).toBe(false)
    }
    expect(strict.accepts('https://8.8.8.8/x')).toBe(true)
    expect(test.accepts('http://127.0.0.1:9/x')).toBe(true)
    expect(test.accepts('http://localhost:9/x')).toBe(true)
    expect(test.accepts('http://10.0.0.5/x')).toBe(false)
  })

  it('does not post to a stored address that is no longer accepted', async () => {
    const { notifier, store, posted } = await setup()
    await store.set('dev-1', {
      sub: { ...phone().sub, endpoint: 'https://192.168.1.2/x' },
      modes: modes({}),
    })
    expect(await notifier.notify('done', { term: null, label: null })).toBe(0)
    expect(posted).toEqual([])
  })

  it('names a terminal as the phone does', async () => {
    const { notifier, terminals } = await setup()
    terminals.panes.set('%3', B)
    expect(await notifier.locate({ id: A })).toEqual({ term: A, label: 'zsh 1' })
    expect(await notifier.locate({ pane: '%3' })).toEqual({ term: B, label: 'PowerShell 2' })
  })

  it('calls the Unix shell shell off WSL', async () => {
    const { notifier } = await setup({ os: 'shell' })
    expect(await notifier.locate({ id: A })).toEqual({ term: A, label: 'shell 1' })
  })

  it('knows no terminal for nothing, an unknown id, an unknown pane or a failed lookup', async () => {
    const { notifier, terminals, lines } = await setup()
    const none = { term: null, label: null }
    expect(await notifier.locate(undefined)).toEqual(none)
    expect(await notifier.locate({ id: 'nope' })).toEqual(none)
    expect(await notifier.locate({ pane: '%9' })).toEqual(none)
    terminals.paneSession = async () => {
      throw new Error('tmux failed')
    }
    expect(await notifier.locate({ pane: '%1' })).toEqual(none)
    expect(lines.some((line) => line.startsWith('push.locate_failed'))).toBe(true)
  })
})

describe('notify', () => {
  it('puts only fixed fields in the payload, which only the phone can read', async () => {
    const { notifier, posted } = await setup()
    const ua = phone()
    await notifier.subscribe('dev-1', ua.sub, modes({ needs: 'quiet' }))
    await notifier.notify('needs', { term: A, label: 'zsh 1' }, { tool: 'Bash', ask: B })
    expect(JSON.parse(decrypt(posted[0]?.body as Uint8Array, ua))).toEqual({
      k: 'needs',
      host: 'LAPTOP-EXAMPLE',
      laptop: await laptopTag(AGENT_KEY),
      term: A,
      label: 'zsh 1',
      tool: 'Bash',
      ask: B,
      quiet: true,
    })
  })

  it('sends to each device that wants the kind', async () => {
    const { notifier, posted } = await setup()
    await notifier.subscribe(
      'dev-1',
      { ...phone().sub, endpoint: 'https://push.example.com/1' },
      DEFAULT_MODES,
    )
    await notifier.subscribe(
      'dev-2',
      { ...phone().sub, endpoint: 'https://push.example.com/2' },
      modes({ done: 'off' }),
    )
    expect(await notifier.notify('done', { term: A, label: 'zsh 1' })).toBe(1)
    expect(posted.map((request) => request.url)).toEqual(['https://push.example.com/1'])
    expect(posted[0]?.headers.urgency).toBe('normal')
  })

  it('sends a needs push quickly, and quiet where the device asked for quiet', async () => {
    const { notifier, posted } = await setup()
    await notifier.subscribe(
      'dev-1',
      { ...phone().sub, endpoint: 'https://push.example.com/1' },
      modes({ needs: 'quiet' }),
    )
    expect(
      await notifier.notify('needs', { term: null, label: null }, { tool: 'Bash', ask: A }),
    ).toBe(1)
    expect(posted[0]?.headers.urgency).toBe('high')
  })

  it('drops a subscription that the push service no longer knows', async () => {
    for (const status of [404, 410]) {
      const { notifier, store, lines } = await setup({ status })
      await notifier.subscribe(
        'dev-1',
        { ...phone().sub, endpoint: 'https://push.example.com/1' },
        DEFAULT_MODES,
      )
      expect(await notifier.notify('done', { term: null, label: null })).toBe(0)
      expect(store.ids()).toEqual([])
      expect(lines.some((line) => line.startsWith('push.expired'))).toBe(true)
    }
  })

  it('keeps the subscription when the push service fails or cannot be reached', async () => {
    for (const status of [500, 0, 301]) {
      const { notifier, store, lines } = await setup({ status })
      await notifier.subscribe(
        'dev-1',
        { ...phone().sub, endpoint: 'https://push.example.com/1' },
        DEFAULT_MODES,
      )
      expect(await notifier.notify('done', { term: null, label: null })).toBe(0)
      expect(store.ids()).toEqual(['dev-1'])
      expect(lines.some((line) => line.startsWith('push.failed'))).toBe(true)
    }
  })

  it('forgets the subscription of a device that was removed', async () => {
    const { notifier, store, known, posted } = await setup()
    await notifier.subscribe(
      'dev-1',
      { ...phone().sub, endpoint: 'https://push.example.com/1' },
      DEFAULT_MODES,
    )
    known.delete('dev-1')
    expect(await notifier.notify('done', { term: null, label: null })).toBe(0)
    expect(store.ids()).toEqual([])
    expect(posted).toEqual([])
  })

  it('does not let one bad subscription stop the others', async () => {
    const { notifier, posted, lines } = await setup()
    const bad = { ...phone().sub, p256dh: toBase64Url(new Uint8Array(65).fill(4)) }
    await notifier.subscribe('dev-1', bad, DEFAULT_MODES)
    await notifier.subscribe(
      'dev-2',
      { ...phone().sub, endpoint: 'https://push.example.com/2' },
      DEFAULT_MODES,
    )
    expect(await notifier.notify('done', { term: null, label: null })).toBe(1)
    expect(posted.map((request) => request.url)).toEqual(['https://push.example.com/2'])
    expect(lines.some((line) => line.startsWith('push.failed'))).toBe(true)
  })

  it('does not let a push file that cannot be written stop the others', async () => {
    const { notifier, store, known, posted } = await setup({ status: 410 })
    await notifier.subscribe(
      'dev-1',
      { ...phone().sub, endpoint: 'https://push.example.com/1' },
      DEFAULT_MODES,
    )
    await notifier.subscribe(
      'dev-2',
      { ...phone().sub, endpoint: 'https://push.example.com/2' },
      DEFAULT_MODES,
    )
    known.delete('dev-2')
    store.remove = async () => {
      throw new Error('disk full')
    }
    expect(await notifier.notify('done', { term: null, label: null })).toBe(0)
    expect(posted).toHaveLength(1)
  })

  it('sends nothing with no subscription', async () => {
    const { notifier, posted } = await setup()
    expect(await notifier.notify('command', { term: null, label: null })).toBe(0)
    expect(posted).toEqual([])
  })
})
