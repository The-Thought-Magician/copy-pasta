import { DEFAULT_MODES, toBase64Url } from '@copy-pasta/protocol'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { FakeViewport, fakeTerminals } from '../../test/fake-terminal.ts'
import { fakeTransfers } from '../../test/fake-transfers.ts'
import { FakeScheduler } from '../../test/scheduler.ts'
import { createIntentStore, type Intent } from '../intent.ts'
import type { BrowserPush } from '../net/push.ts'
import { Session } from './Session.tsx'

const A = 'AAAAAAAAAAAAAAAAAAAAAA'
const push: BrowserPush = {
  supported: () => true,
  permission: () => 'default',
  request: async () => 'granted',
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
}

function setup(options: { intent?: Intent; withIntent?: boolean } = {}) {
  const conn = new FakeConnection()
  conn.snapshot = { ...conn.snapshot, terms: [{ id: A, shell: 'zsh' }] }
  const intent = options.intent ? createIntentStore(options.intent) : undefined
  const terminals = fakeTerminals()
  const view = render(
    <Session
      services={{
        conn,
        transfers: fakeTransfers().transfers,
        save: async () => {},
        createTerminal: terminals.create,
        viewport: new FakeViewport(),
        clipboard: { readText: async () => '', writeText: async () => {} },
        schedule: new FakeScheduler().schedule,
        commands: { load: async () => [], save: async () => {} },
        laptops: { choices: [{ id: 'a', name: 'L' }], selectedId: 'a', onSelect: () => {} },
        onAdd: () => {},
        onForget: () => {},
        push,
        intent,
      }}
    />,
  )
  return { conn, intent, view }
}

const requests = (conn: FakeConnection) => conn.waiting.map((entry) => entry.message.t)

describe('Session notifications', () => {
  it('shows no notification settings and asks nothing of a laptop without the features', () => {
    const { conn } = setup()
    expect(screen.queryByRole('heading', { name: 'Notifications' })).toBeNull()
    expect(requests(conn)).toEqual([])
  })

  it('shows the settings when the laptop lists notify', async () => {
    const { conn } = setup()
    act(() => conn.set({ features: ['notify'] }))
    await userEvent.setup().click(screen.getByRole('tab', { name: 'More' }))
    expect(screen.getByRole('heading', { name: 'Notifications' })).toBeInTheDocument()
    expect(requests(conn)).toEqual(['push.get'])
    await act(async () =>
      conn.last.resolve({
        t: 'push.info',
        re: 'r1',
        key: toBase64Url(new Uint8Array(65)),
        on: false,
        modes: DEFAULT_MODES,
      }),
    )
  })

  it('looks for permission questions when the laptop lists approve', () => {
    const { conn } = setup()
    act(() => conn.set({ features: ['approve'] }))
    expect(requests(conn)).toEqual(['ask.get'])
  })

  it('hides both while locked', () => {
    const { conn } = setup()
    act(() => conn.set({ features: ['notify', 'approve'], status: 'locked' }))
    expect(screen.queryByRole('heading', { name: 'Notifications' })).toBeNull()
    expect(requests(conn)).toEqual([])
  })

  it('opens the terminal named by a tap on a notification', async () => {
    const { conn, intent } = setup({ intent: { term: A } })
    expect(await screen.findByRole('tab', { name: 'Terminal', selected: true })).toBeInTheDocument()
    expect(conn.last.message).toMatchObject({ t: 'term.attach', id: A })
    expect(intent?.get()).toBeUndefined()
  })

  it('does not switch tabs for a tap that is only about a question', () => {
    setup({ intent: { ask: A } })
    expect(screen.getByRole('tab', { name: 'Clipboard', selected: true })).toBeInTheDocument()
  })

  it('opens the Approvals page from More, hides the banner there, and opens a request and a terminal from it', async () => {
    const { conn } = setup()
    act(() =>
      conn.set({
        features: ['approve', 'approve.rules', 'approve.sessions', 'approve.history'],
      }),
    )
    const ask = { id: A, tool: 'Bash', term: A, label: 'zsh 1', at: 1, detail: 'ls' }
    await act(async () => conn.last.resolve({ t: 'ask.list', re: 'r1', asks: [ask] }))
    expect(screen.getByText('Claude needs you in zsh 1')).toBeInTheDocument()
    const user = userEvent.setup()
    await user.click(screen.getByRole('tab', { name: /More/ }))
    await user.click(screen.getByRole('button', { name: 'Approvals · 1 waiting' }))
    expect(screen.queryByText('Claude needs you in zsh 1')).toBeNull()
    expect(requests(conn).slice(-3)).toEqual(['rules.get', 'claude.get', 'answers.get'])
    await act(async () =>
      conn.waiting
        .find((w) => w.message.t === 'claude.get')
        ?.resolve({
          t: 'claude.list',
          re: 'r3',
          sessions: [{ terminal: A, label: 'zsh 1', state: 'working', since: 1 }],
        }),
    )
    await user.click(screen.getByRole('button', { name: /Working/ }))
    expect(await screen.findByRole('tab', { name: 'Terminal', selected: true })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /More/ }))
    expect(screen.getByRole('button', { name: 'Approvals · 1 waiting' })).toBeInTheDocument()
    expect(screen.getByText('Claude needs you in zsh 1')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Approvals · 1 waiting' }))
    await user.click(screen.getByRole('button', { name: /Bash in zsh 1/ }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})
