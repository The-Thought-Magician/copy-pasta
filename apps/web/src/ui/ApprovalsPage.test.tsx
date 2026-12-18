import { type AgentMessage, type Ask, ruleChallenge, toBase64Url } from '@copy-pasta/protocol'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { ConnectionLostError, RequestError } from '../net/connection.ts'
import { PasskeyError } from '../net/passkey.ts'
import { ApprovalsPage, waitingRow } from './ApprovalsPage.tsx'
import type { Asks } from './useAsks.ts'

const ALL = ['approve', 'approve.rules', 'approve.sessions', 'approve.history']
const ID = 'AAAAAAAAAAAAAAAAAAAAAA'
const NONCE = toBase64Url(new Uint8Array(32).fill(3))
const ask: Ask = {
  id: ID,
  tool: 'Bash',
  term: ID,
  label: 'zsh 1',
  at: 1,
  detail: 'git status\nmore',
}

function asks(all: Ask[] = [ask]): Asks {
  return {
    all,
    shown: all,
    pinnedChoice: undefined,
    notice: undefined,
    setNotice: vi.fn(),
    later: vi.fn(),
    review: vi.fn(),
    open: vi.fn(),
  }
}

function find(conn: FakeConnection, t: string) {
  const entry = conn.waiting.filter((waiting) => waiting.message.t === t).at(-1)
  if (!entry) throw new Error(`no ${t} request`)
  return entry
}

async function answer(conn: FakeConnection, t: string, reply: object) {
  const entry = find(conn, t)
  await act(async () =>
    entry.resolve({ ...reply, re: (entry.message as { re: string }).re } as AgentMessage),
  )
}

const rulesList = {
  t: 'rules.list',
  defaults: ['Read', 'Bash: git status'],
  sessions: [{ id: ID, tool: 'Bash', terminal: ID, label: 'zsh 1', at: 1 }],
}
const claudeList = {
  t: 'claude.list',
  sessions: [
    { terminal: ID, label: 'zsh 1', state: 'waiting', since: 1 },
    { terminal: 'BBBBBBBBBBBBBBBBBBBBBB', label: 'zsh 2', state: 'done', since: 2 },
  ],
}
const answersList = {
  t: 'answers.list',
  items: [
    { at: 1, tool: 'Bash', label: 'zsh 1', allow: true, by: 'default rule' },
    { at: 2, tool: 'Edit', label: null, allow: false, by: 'My Pixel' },
  ],
}

async function open(options: { features?: string[]; all?: Ask[]; fill?: boolean } = {}) {
  const conn = new FakeConnection()
  const model = asks(options.all)
  const onBack = vi.fn()
  const onOpenTerminal = vi.fn()
  render(
    <ApprovalsPage
      conn={conn}
      features={options.features ?? ALL}
      asks={model}
      onBack={onBack}
      onOpenTerminal={onOpenTerminal}
    />,
  )
  if (options.fill !== false && (options.features ?? ALL).includes('approve.rules')) {
    await answer(conn, 'rules.get', rulesList)
    await answer(conn, 'claude.get', claudeList)
    await answer(conn, 'answers.get', answersList)
  }
  return { conn, model, onBack, onOpenTerminal, user: userEvent.setup() }
}

describe('the page', () => {
  it('names the row by how many wait', () => {
    expect(waitingRow(0)).toBe('Approvals')
    expect(waitingRow(2)).toBe('Approvals · 2 waiting')
  })

  it('shows every section the laptop offers', async () => {
    const { conn } = await open()
    expect(conn.waiting.map((w) => w.message.t)).toEqual(['rules.get', 'claude.get', 'answers.get'])
    const waiting = screen.getByRole('region', { name: 'Waiting' })
    expect(waiting).toHaveTextContent('Bash in zsh 1')
    expect(waiting).toHaveTextContent('git status')
    expect(waiting).not.toHaveTextContent('more')
    expect(screen.getByRole('region', { name: 'Claude sessions' })).toHaveTextContent(
      'zsh 1Waiting for you',
    )
    expect(screen.getByRole('region', { name: 'Claude sessions' })).toHaveTextContent('Done')
    expect(screen.getByRole('region', { name: 'Session rules' })).toHaveTextContent('Bash in zsh 1')
    expect(screen.getByRole('region', { name: 'Default rules' })).toHaveTextContent(
      'Bash: git status',
    )
    expect(screen.getByRole('region', { name: 'Default rules' })).toHaveTextContent(
      'Rules widen what runs without you',
    )
    const history = within(screen.getByRole('region', { name: 'History' })).getAllByRole('listitem')
    expect(history[0]).toHaveTextContent('Edit')
    expect(history[0]).toHaveTextContent('Denied by My Pixel')
    expect(history[1]).toHaveTextContent('Bash in zsh 1')
    expect(history[1]).toHaveTextContent('Allowed by default rule')
  })

  it('shows only Waiting for a laptop that offers nothing more, and sends no new request', async () => {
    const { conn } = await open({
      features: ['approve'],
      all: [ask, { ...ask, id: 'CCCCCCCCCCCCCCCCCCCCCC', label: null, detail: 'one line' }],
    })
    expect(conn.waiting).toEqual([])
    expect(screen.queryByRole('region', { name: 'History' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Default rules' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Claude sessions' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Waiting' })).toHaveTextContent('Bashone line')
  })

  it('says so when a list is empty', async () => {
    const { conn } = await open({ all: [], fill: false })
    expect(screen.getByText('Nothing is waiting for you.')).toBeInTheDocument()
    expect(screen.getByText(/No Claude Code session has reported/)).toBeInTheDocument()
    expect(screen.getByText(/Choosing "Allow/)).toBeInTheDocument()
    expect(screen.getByText('No answers yet.')).toBeInTheDocument()
    await answer(conn, 'rules.get', { t: 'rules.list', defaults: [], sessions: [] })
    await answer(conn, 'claude.get', { t: 'claude.list', sessions: [] })
    await answer(conn, 'answers.get', { t: 'answers.list', items: [] })
    expect(screen.getByText('No answers yet.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull()
  })

  it('takes a list the laptop sends again, and ignores other messages', async () => {
    const { conn } = await open()
    act(() => {
      conn.emit({ t: 'rules.list', defaults: ['Grep'], sessions: [] })
      conn.emit({ t: 'claude.list', sessions: [] })
      conn.emit({ t: 'answers.list', items: [] })
      conn.emit({ t: 'ask.gone', id: ID })
    })
    expect(screen.getByRole('region', { name: 'Default rules' })).toHaveTextContent('Grep')
    expect(screen.queryByText('Bash: git status')).toBeNull()
    expect(screen.getByText('No answers yet.')).toBeInTheDocument()
  })

  it('does not fail when a request is refused', async () => {
    const { conn } = await open({ fill: false })
    await act(async () => find(conn, 'rules.get').reject(new ConnectionLostError()))
    expect(screen.getByRole('region', { name: 'Default rules' })).toBeInTheDocument()
  })

  it('drops an answer that comes after the page is closed', async () => {
    const conn = new FakeConnection()
    const view = render(
      <ApprovalsPage
        conn={conn}
        features={ALL}
        asks={asks()}
        onBack={() => {}}
        onOpenTerminal={() => {}}
      />,
    )
    view.unmount()
    await answer(conn, 'rules.get', rulesList)
  })
})

describe('taps', () => {
  it('opens the sheet on a waiting request, a terminal, and goes back', async () => {
    const { model, user, onBack, onOpenTerminal } = await open()
    await user.click(screen.getByRole('button', { name: /Bash in zsh 1/ }))
    expect(model.open).toHaveBeenCalledWith(ID)
    await user.click(screen.getByRole('button', { name: /zsh 2/ }))
    expect(onOpenTerminal).toHaveBeenCalledWith('BBBBBBBBBBBBBBBBBBBBBB')
    await user.click(screen.getByRole('button', { name: '‹ More' }))
    expect(onBack).toHaveBeenCalled()
  })

  it('revokes a session rule and removes a default rule', async () => {
    const { conn, user } = await open()
    await user.click(screen.getByRole('button', { name: 'Revoke' }))
    expect(find(conn, 'rule.revoke').message).toMatchObject({ id: ID })
    await answer(conn, 'rule.revoke', { t: 'ok' })
    await user.click(screen.getByRole('button', { name: 'Delete Read' }))
    expect(find(conn, 'rule.remove').message).toMatchObject({ rule: 'Read' })
    await answer(conn, 'rule.remove', { t: 'ok' })
  })

  it('says why a change was refused', async () => {
    const { conn, user } = await open()
    await user.click(screen.getByRole('button', { name: 'Delete Read' }))
    await act(async () => find(conn, 'rule.remove').reject(new RequestError('gone', 'It is gone.')))
    expect(screen.getByRole('status')).toHaveTextContent('It is gone.')
    await user.click(screen.getByRole('button', { name: 'Delete Read' }))
    await act(async () => find(conn, 'rule.remove').reject(new Error('x')))
    expect(screen.getByRole('status')).toHaveTextContent('Something went wrong')
  })
})

describe('adding and changing a rule', () => {
  async function typeRule(user: ReturnType<typeof userEvent.setup>, text: string) {
    const field = screen.getByRole('textbox')
    await user.clear(field)
    if (text) await user.type(field, text)
  }

  async function save(conn: FakeConnection, user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'Save with passkey' }))
    await answer(conn, 'rule.begin', { t: 'rule.challenge', nonce: NONCE })
  }

  it('asks for a passkey check made for the text, then adds', async () => {
    const { conn, user } = await open()
    await user.click(screen.getByRole('button', { name: 'Add a rule' }))
    expect(screen.getByRole('button', { name: 'Save with passkey' })).toBeDisabled()
    await typeRule(user, 'Bash: a; b')
    expect(screen.getByRole('alert')).toHaveTextContent('cannot hold')
    await typeRule(user, 'Grep')
    expect(screen.queryByRole('alert')).toBeNull()
    await save(conn, user)
    expect(find(conn, 'rule.begin').message).toMatchObject({ rule: 'Grep' })
    await waitFor(() => expect(conn.asserted).toHaveLength(1))
    expect(conn.asserted[0]).toEqual(await ruleChallenge('Grep', NONCE))
    await waitFor(() => find(conn, 'rule.add'))
    await answer(conn, 'rule.add', { t: 'ok' })
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
    expect(conn.waiting.some((w) => w.message.t === 'rule.remove')).toBe(false)
  })

  it('changes a rule by adding the new text and removing the old one', async () => {
    const { conn, user } = await open()
    await user.click(screen.getByRole('button', { name: 'Edit Read' }))
    expect(screen.getByRole('textbox')).toHaveValue('Read')
    await typeRule(user, 'Read: ~/code')
    await save(conn, user)
    await waitFor(() => find(conn, 'rule.add'))
    await answer(conn, 'rule.add', { t: 'ok' })
    await waitFor(() => find(conn, 'rule.remove'))
    expect(find(conn, 'rule.remove').message).toMatchObject({ rule: 'Read' })
    await answer(conn, 'rule.remove', { t: 'ok' })
  })

  it('does not remove the old text when the change leaves the rule as it was', async () => {
    const { conn, user } = await open()
    await user.click(screen.getByRole('button', { name: 'Edit Read' }))
    await save(conn, user)
    await waitFor(() => find(conn, 'rule.add'))
    await answer(conn, 'rule.add', { t: 'ok' })
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
    expect(conn.waiting.some((w) => w.message.t === 'rule.remove')).toBe(false)
  })

  it('keeps the sheet and says what went wrong', async () => {
    const { conn, user } = await open()
    await user.click(screen.getByRole('button', { name: 'Add a rule' }))
    await typeRule(user, 'Grep')
    conn.assertFailure = new PasskeyError('cancelled')
    await save(conn, user)
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('was cancelled'))
    conn.assertFailure = new PasskeyError('failed')
    await user.click(screen.getByRole('button', { name: 'Save with passkey' }))
    await answer(conn, 'rule.begin', { t: 'rule.challenge', nonce: NONCE })
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('did not work'))
    await user.click(screen.getByRole('button', { name: 'Save with passkey' }))
    await answer(conn, 'rule.begin', { t: 'ok' })
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Something went wrong'),
    )
    expect(screen.getByRole('textbox')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('textbox')).toBeNull()
  })
})
