import { generateIdentity } from '@copy-pasta/protocol'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { FakeViewport, fakeTerminals } from '../../test/fake-terminal.ts'
import { fakeTransfers } from '../../test/fake-transfers.ts'
import { FakeScheduler } from '../../test/scheduler.ts'
import { createIntentStore, type Intent } from '../intent.ts'
import type { Shared } from '../share.ts'
import type { Laptop } from '../storage.ts'
import { App } from './App.tsx'

async function laptop(id: string, host = ''): Promise<Laptop> {
  const identity = await generateIdentity()
  return {
    id,
    host,
    credentials: {
      deviceId: `dev-${id}`,
      deviceKey: identity.privateKey,
      devicePublicKey: identity.publicKey,
      agentKey: identity.publicKey,
      credentialId: 'c',
      token: 't',
    },
  }
}

async function setup(
  options: {
    standalone?: boolean
    paired?: number
    initialCode?: string
    share?: Shared
    intent?: Intent
  } = {},
) {
  let all = await Promise.all(
    Array.from({ length: options.paired ?? 0 }, (_, i) =>
      laptop(`l${i + 1}`, ['ONE', 'TWO', ''][i] ?? ''),
    ),
  )
  let selected = all[0]?.id
  const connections: FakeConnection[] = []
  const files = fakeTransfers()
  const terminals = fakeTerminals()
  const viewport = new FakeViewport()
  const scheduler = new FakeScheduler()
  const startSession = vi.fn((_laptop: Laptop) => {
    const conn = new FakeConnection()
    connections.push(conn)
    return {
      conn,
      transfers: files.transfers,
      save: async () => {},
      createTerminal: terminals.create,
      viewport,
      clipboard: { readText: async () => '', writeText: async () => {} },
      commands: { load: async () => [], save: async () => {} },
      schedule: scheduler.schedule,
    }
  })
  const forget = vi.fn(async (id: string) => {
    all = all.filter((l) => l.id !== id)
    selected = all[0]?.id
  })
  const select = vi.fn(async (id: string) => {
    selected = id
  })
  const clearShare = vi.fn(async () => {})
  const intent = createIntentStore(options.intent)
  const tagOf = async (l: Laptop) => `tag-of-${l.id}`
  const loadLaptops = vi.fn(async () => ({ laptops: all, selected }))
  let finish: ((ok: boolean) => void) | undefined
  const pair = vi.fn(() => ({
    done: new Promise<{ ok: true } | { ok: false; reason: 'failed' }>((resolve) => {
      finish = (ok) => resolve(ok ? { ok: true } : { ok: false, reason: 'failed' })
    }),
    cancel: () => {},
  }))
  render(
    <App
      standalone={options.standalone ?? true}
      platform="ios"
      initialCode={options.initialCode}
      laptops={all}
      selectedId={selected}
      share={options.share}
      now={() => Date.now()}
      intent={intent}
      tagOf={tagOf}
      camera={{
        open: async () => ({ stream: {} as MediaStream, read: () => undefined, stop: () => {} }),
      }}
      pair={pair}
      loadLaptops={loadLaptops}
      select={select}
      startSession={startSession}
      forget={forget}
      clearShare={clearShare}
    />,
  )
  return {
    connections,
    startSession,
    forget,
    select,
    clearShare,
    intent,
    loadLaptops,
    pair,
    addLaptop: async () => {
      all = [...all, await laptop(`l${all.length + 1}`)]
      selected = all.at(-1)?.id
    },
    finish: (ok: boolean) => finish?.(ok),
    user: userEvent.setup(),
  }
}

const shared = (): Shared => ({
  title: '',
  text: 'shared words',
  url: '',
  files: [],
  at: Date.now(),
})

describe('App', () => {
  it('asks the user to add it to the home screen first, with a way to carry on', async () => {
    const s = await setup({ standalone: false })
    expect(
      screen.getByRole('heading', { name: 'Add copy-pasta to your home screen' }),
    ).toBeInTheDocument()
    await s.user.click(screen.getByRole('button', { name: 'Continue in the browser' }))
    expect(screen.getByRole('heading', { name: 'Pair with your laptop' })).toBeInTheDocument()
  })

  it('goes straight to pairing when installed and not yet paired', async () => {
    await setup({ initialCode: 'abc' })
    expect(screen.getByRole('heading', { name: 'Pair with your laptop' })).toBeInTheDocument()
    expect(screen.getByLabelText('Pairing code')).toHaveValue('abc')
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  })

  it('does not nag a paired phone that is opened in a browser tab', async () => {
    const s = await setup({ standalone: false, paired: 1 })
    expect(screen.queryByRole('heading', { name: 'Add copy-pasta to your home screen' })).toBeNull()
    expect(s.connections[0]?.starts).toBe(1)
  })

  it('starts the connection for the selected laptop', async () => {
    const s = await setup({ paired: 2 })
    expect(s.startSession).toHaveBeenCalledOnce()
    expect(s.startSession.mock.calls[0]?.[0].id).toBe('l1')
    expect(s.connections[0]?.starts).toBe(1)
    expect(screen.getByRole('status')).toHaveTextContent('Connected')
  })

  it('moves from pairing to the session when pairing succeeds', async () => {
    const s = await setup({ initialCode: 'abc' })
    await s.user.click(screen.getByRole('button', { name: 'Pair' }))
    expect(s.pair).toHaveBeenCalled()
    await s.addLaptop()
    await act(async () => s.finish(true))
    await waitFor(() => expect(s.connections[0]?.starts).toBe(1))
    expect(await screen.findByRole('tab', { name: 'Clipboard' })).toBeInTheDocument()
  })

  it('forgets the only laptop and returns to pairing', async () => {
    const s = await setup({ paired: 1 })
    await s.user.click(screen.getByRole('tab', { name: 'More' }))
    await s.user.click(screen.getByRole('button', { name: 'Forget this laptop' }))
    await s.user.click(screen.getByRole('button', { name: 'Forget' }))
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Pair with your laptop' })).toBeInTheDocument(),
    )
    expect(s.forget).toHaveBeenCalledWith('l1')
    expect(s.connections[0]?.starts).toBe(1)
  })

  it('forgets one laptop and carries on with the next', async () => {
    const s = await setup({ paired: 2 })
    await s.user.click(screen.getByRole('tab', { name: 'More' }))
    await s.user.click(screen.getByRole('button', { name: 'Forget this laptop' }))
    await s.user.click(screen.getByRole('button', { name: 'Forget' }))
    await waitFor(() => expect(s.startSession).toHaveBeenCalledTimes(2))
    expect(s.forget).toHaveBeenCalledWith('l1')
    expect(s.startSession.mock.calls[1]?.[0].id).toBe('l2')
  })
})

describe('App with several laptops', () => {
  it('names a laptop by its saved name, or by its place in the list', async () => {
    const s = await setup({ paired: 3 })
    await s.user.click(screen.getByRole('button', { name: /Change laptop/ }))
    expect(screen.getByRole('button', { name: 'LAPTOP' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'TWO' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Laptop 3' })).toBeInTheDocument()
  })

  it('switches: closes the current connection and connects to the other', async () => {
    const s = await setup({ paired: 2 })
    const first = s.connections[0] as FakeConnection
    const stop = vi.spyOn(first, 'stop')
    await s.user.click(screen.getByRole('button', { name: /Change laptop/ }))
    await s.user.click(screen.getByRole('button', { name: 'TWO' }))
    await waitFor(() => expect(s.connections).toHaveLength(2))
    expect(s.select).toHaveBeenCalledWith('l2')
    expect(stop).toHaveBeenCalled()
    expect(s.connections[1]?.starts).toBe(1)
    expect(s.startSession.mock.calls[1]?.[0].id).toBe('l2')
  })

  it('adds a laptop from More without removing the others, and can cancel', async () => {
    const s = await setup({ paired: 1 })
    await s.user.click(screen.getByRole('tab', { name: 'More' }))
    await s.user.click(screen.getByRole('button', { name: 'Add a laptop' }))
    expect(screen.getByRole('heading', { name: 'Add a laptop' })).toBeInTheDocument()
    await s.user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(s.connections).toHaveLength(2))
    expect(s.forget).not.toHaveBeenCalled()
  })

  it('selects the new laptop once it is paired', async () => {
    const s = await setup({ paired: 1 })
    await s.user.click(screen.getByRole('tab', { name: 'More' }))
    await s.user.click(screen.getByRole('button', { name: 'Add a laptop' }))
    await s.user.type(screen.getByLabelText('Pairing code'), 'abc')
    await s.user.click(screen.getByRole('button', { name: 'Pair' }))
    await s.addLaptop()
    await act(async () => s.finish(true))
    await waitFor(() => expect(s.startSession.mock.calls.at(-1)?.[0].id).toBe('l2'))
    expect(await screen.findByRole('tab', { name: 'Clipboard' })).toBeInTheDocument()
  })
})

describe('App with something shared', () => {
  it('shows the share sheet over the selected laptop', async () => {
    await setup({ paired: 1, share: shared() })
    expect(screen.getByRole('dialog', { name: 'Send to laptop' })).toBeInTheDocument()
    expect(screen.getByText('shared words')).toBeInTheDocument()
  })

  it('clears the stored item when the sheet is cancelled, and when it is sent', async () => {
    const s = await setup({ paired: 1, share: shared() })
    await s.user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(s.clearShare).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog', { name: 'Send to laptop' })).toBeNull()
  })

  it('clears the stored item once it is sent', async () => {
    const s = await setup({ paired: 1, share: shared() })
    await s.user.click(screen.getByRole('button', { name: 'Copy to laptop clipboard' }))
    await act(async () => s.connections[0]?.last.resolve({ t: 'ok', re: 'r1' }))
    expect(s.clearShare).toHaveBeenCalledOnce()
    expect(screen.getByRole('dialog', { name: 'Send to laptop' })).toBeInTheDocument()
  })

  it('says nothing was sent when the phone is not paired, and drops the item', async () => {
    const s = await setup({ share: shared() })
    expect(screen.getByRole('status')).toHaveTextContent('Nothing was sent. Pair a laptop first')
    expect(s.clearShare).toHaveBeenCalledOnce()
  })
})

describe('App with a tap on a notification', () => {
  // The fake tag of laptop l2 is 'tag-of-l2'; a real tag is 8 hex digits, which only the intent parser checks.
  it('switches to the laptop that sent it before the question or terminal is shown', async () => {
    const s = await setup({ paired: 2, intent: { laptop: 'tag-of-l2', term: 'T' } })
    await waitFor(() => expect(s.select).toHaveBeenCalledWith('l2'))
    await waitFor(() => expect(s.startSession.mock.calls.at(-1)?.[0].id).toBe('l2'))
    expect(s.intent.get()).toEqual({ term: 'T' })
  })

  it('stays on the selected laptop for an unknown tag, and still passes the rest on', async () => {
    const s = await setup({ paired: 2, intent: { laptop: 'nothing', ask: 'Q' } })
    await waitFor(() => expect(s.intent.get()).toEqual({ ask: 'Q' }))
    expect(s.select).not.toHaveBeenCalled()
    expect(s.startSession).toHaveBeenCalledOnce()
  })

  it('does not switch when the laptop that sent it is already the one open', async () => {
    const s = await setup({ paired: 2, intent: { laptop: 'tag-of-l1' } })
    await waitFor(() => expect(s.intent.get()).toBeUndefined())
    expect(s.select).not.toHaveBeenCalled()
  })

  it('drops the tag when no laptop is paired', async () => {
    const s = await setup({ intent: { laptop: 'tag-of-l1' } })
    await waitFor(() => expect(s.intent.get()).toBeUndefined())
  })
})
