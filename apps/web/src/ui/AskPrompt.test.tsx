import { type Ask, approveChallenge } from '@copy-pasta/protocol'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { createIntentStore, type Intent } from '../intent.ts'
import { PasskeyError } from '../net/passkey.ts'
import { AskPrompt } from './AskPrompt.tsx'

const A = 'AAAAAAAAAAAAAAAAAAAAAA'
const B = 'BBBBBBBBBBBBBBBBBBBBBB'
const ask = (id: string, over: Partial<Ask> = {}): Ask => ({
  id,
  tool: 'Bash',
  term: A,
  label: 'zsh 2',
  at: 1,
  detail: 'rm -rf build',
  ...over,
})

async function setup(
  options: { asks?: Ask[]; intent?: Intent; connected?: boolean; verify?: boolean } = {},
) {
  const conn = new FakeConnection()
  if (options.verify) conn.snapshot = { ...conn.snapshot, features: ['approve', 'approve.verify'] }
  if (options.connected === false) conn.snapshot = { ...conn.snapshot, status: 'locked' }
  const intent = createIntentStore(options.intent)
  const view = render(<AskPrompt conn={conn} intent={intent} />)
  if (options.connected !== false) {
    await act(async () => conn.last.resolve({ t: 'ask.list', re: 'r1', asks: options.asks ?? [] }))
  }
  return { conn, intent, view, user: userEvent.setup() }
}

describe('AskPrompt', () => {
  it('shows nothing and asks for nothing while locked', async () => {
    const { conn, view } = await setup({ connected: false })
    expect(conn.waiting).toHaveLength(0)
    expect(view.container).toBeEmptyDOMElement()
  })

  it('asks for the waiting questions and shows the tool, the terminal and the whole request', async () => {
    const { conn } = await setup({ asks: [ask(A)] })
    expect(conn.waiting[0]?.message).toEqual({ t: 'ask.get', re: 'r1' })
    expect(screen.getByRole('heading')).toHaveTextContent('Claude Code wants to use Bash in zsh 2')
    expect(screen.getByText('rm -rf build')).toBeInTheDocument()
  })

  it('shows a question without a terminal or a detail', async () => {
    await setup({ asks: [ask(A, { label: null, term: null, detail: '' })] })
    expect(screen.getByRole('heading')).toHaveTextContent(/^Claude Code wants to use Bash$/)
    expect(document.querySelector('.ask-detail')).toBeNull()
  })

  it('adds a new question and drops one that is gone', async () => {
    const { conn } = await setup()
    act(() => conn.emit({ t: 'ask.new', ask: ask(A) }))
    act(() => conn.emit({ t: 'ask.new', ask: ask(A) }))
    act(() => conn.emit({ t: 'ask.new', ask: ask(B, { tool: 'Edit' }) }))
    expect(screen.getByText('1 of 2')).toBeInTheDocument()
    expect(screen.getByRole('heading')).toHaveTextContent('Bash')
    act(() => conn.emit({ t: 'ask.gone', id: A }))
    expect(screen.getByRole('heading')).toHaveTextContent('Edit')
    expect(screen.queryByText(/ of /)).toBeNull()
    act(() => conn.emit({ t: 'ok', re: 'x' }))
    expect(screen.getAllByRole('heading')).toHaveLength(1)
  })

  it('is a modal dialog with the focus in it, and shows the next question after Later', async () => {
    const { user } = await setup({ asks: [ask(A), ask(B, { tool: 'Edit' })] })
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveFocus()
    expect(dialog).toHaveAccessibleName(/Bash/)
    await user.click(screen.getByRole('button', { name: 'Later' }))
    expect(screen.getByRole('dialog')).toHaveAccessibleName(/Edit/)
    await user.click(screen.getByRole('button', { name: 'Later' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps a question that arrived before the list', async () => {
    const conn = new FakeConnection()
    render(<AskPrompt conn={conn} intent={createIntentStore()} />)
    act(() => conn.emit({ t: 'ask.new', ask: ask(B) }))
    await act(async () => conn.last.resolve({ t: 'ask.list', re: 'r1', asks: [ask(A), ask(B)] }))
    expect(screen.getByText('1 of 2')).toBeInTheDocument()
  })

  it('sends Approve or Deny over the session and says what happened', async () => {
    const { conn, user } = await setup({ asks: [ask(A)] })
    await user.click(screen.getByRole('button', { name: 'Approve' }))
    expect(conn.last.message).toEqual({ t: 'ask.answer', re: 'r2', id: A, allow: true })
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r2' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Approved.')
    act(() => conn.emit({ t: 'ask.gone', id: A }))
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('denies, and says when the question is no longer waiting', async () => {
    const { conn, user } = await setup({ asks: [ask(A)] })
    await user.click(screen.getByRole('button', { name: 'Deny' }))
    expect(conn.last.message).toMatchObject({ allow: false })
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r2' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Denied.')
    await user.click(screen.getByRole('button', { name: 'Deny' }))
    await act(async () => conn.last.reject(new Error('gone')))
    expect(await screen.findByRole('status')).toHaveTextContent('no longer waiting')
  })

  it('sends one answer for a double tap', async () => {
    const { conn, user } = await setup({ asks: [ask(A)] })
    const approve = screen.getByRole('button', { name: 'Approve' })
    await user.dblClick(approve)
    expect(conn.waiting.filter((entry) => entry.message.t === 'ask.answer')).toHaveLength(1)
  })

  it('opens the dialog on the request with Approve focused, and sends nothing, when the tap chose Approve', async () => {
    const { conn, intent } = await setup({
      asks: [ask(B, { tool: 'Edit' }), ask(A)],
      intent: { ask: A, answer: 'allow' },
    })
    expect(screen.getByRole('dialog')).toHaveAccessibleName(/Bash/)
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveFocus()
    expect(conn.waiting).toHaveLength(1)
    expect(intent.get()).toBeUndefined()
  })

  it('opens the dialog with Deny focused, and denies nothing by itself, when the tap chose Deny', async () => {
    const { conn } = await setup({ asks: [ask(A)], intent: { ask: A, answer: 'deny' } })
    expect(screen.getByRole('button', { name: 'Deny' })).toHaveFocus()
    expect(conn.waiting).toHaveLength(1)
  })

  it('brings back a question that was put off when its notification is tapped', async () => {
    const { user, intent } = await setup({ asks: [ask(A)] })
    await user.click(screen.getByRole('button', { name: 'Later' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => intent.set({ ask: A }))
    expect(screen.getByRole('dialog')).toHaveFocus()
  })

  it('only shows the question when the tap was on the notification itself', async () => {
    const { conn, intent } = await setup({ asks: [ask(A)], intent: { ask: A } })
    expect(conn.waiting).toHaveLength(1)
    expect(intent.get()).toBeUndefined()
    expect(screen.getByRole('heading')).toBeInTheDocument()
  })

  it('says so when the question is gone by the time the app opens', async () => {
    const { conn } = await setup({ asks: [], intent: { ask: A, answer: 'allow' } })
    expect(conn.waiting).toHaveLength(1)
    expect(await screen.findByRole('status')).toHaveTextContent('no longer waiting')
  })

  it('does not answer before the list has come', async () => {
    const conn = new FakeConnection()
    const intent = createIntentStore({ ask: A, answer: 'allow' })
    render(<AskPrompt conn={conn} intent={intent} />)
    expect(conn.waiting).toHaveLength(1)
    expect(intent.get()).toEqual({ ask: A, answer: 'allow' })
  })

  it('clears the list when the phone locks, and ignores a list that comes late', async () => {
    const { conn } = await setup({ asks: [ask(A)] })
    act(() => conn.set({ status: 'locked' }))
    expect(screen.queryByRole('heading')).toBeNull()
    const late = new FakeConnection()
    const view = render(<AskPrompt conn={late} intent={createIntentStore()} />)
    view.unmount()
    await act(async () => late.last.resolve({ t: 'ask.list', re: 'r1', asks: [ask(A)] }))
    await act(async () => late.last.resolve({ t: 'ok', re: 'r1' }))
  })

  it('stays empty when the laptop does not answer or answers with something else', async () => {
    const conn = new FakeConnection()
    const view = render(<AskPrompt conn={conn} intent={createIntentStore()} />)
    await act(async () => conn.last.reject(new Error('timeout')))
    expect(view.container).toBeEmptyDOMElement()
    const other = new FakeConnection()
    const second = render(<AskPrompt conn={other} intent={createIntentStore()} />)
    await act(async () => other.last.resolve({ t: 'ok', re: 'r1' }))
    expect(second.container).toBeEmptyDOMElement()
  })

  describe('with a laptop that checks the passkey', () => {
    const NONCE = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'

    async function begin(conn: FakeConnection, re: string) {
      expect(conn.last.message).toEqual({ t: 'ask.begin', re, id: A })
      await act(async () => conn.last.resolve({ t: 'ask.challenge', re, id: A, nonce: NONCE }))
    }

    it('asks for the passkey on Approve, for the challenge of that question, and sends the assertion', async () => {
      const { conn, user } = await setup({ asks: [ask(A)], verify: true })
      expect(screen.getByText(/asks for your passkey/)).toBeInTheDocument()
      expect(screen.getByText('rm -rf build')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Approve' }))
      await begin(conn, 'r2')
      expect(conn.asserted).toEqual([await approveChallenge(A, NONCE)])
      await vi.waitFor(() => expect(conn.last.message.t).toBe('ask.approve'))
      expect(conn.last.message).toMatchObject({ t: 'ask.approve', re: 'r3', id: A })
      await act(async () => conn.last.resolve({ t: 'ok', re: 'r3' }))
      expect(await screen.findByRole('status')).toHaveTextContent('Approved.')
    })

    it('runs the passkey check again for every Approve', async () => {
      const { conn, user } = await setup({
        asks: [ask(A), ask(B)],
        verify: true,
      })
      await user.click(screen.getByRole('button', { name: 'Approve' }))
      await begin(conn, 'r2')
      await vi.waitFor(() => expect(conn.asserted).toHaveLength(1))
      await vi.waitFor(() => expect(conn.last.message.t).toBe('ask.approve'))
      await act(async () => conn.last.resolve({ t: 'ok', re: 'r3' }))
      act(() => conn.emit({ t: 'ask.gone', id: A }))
      await user.click(screen.getByRole('button', { name: 'Approve' }))
      await vi.waitFor(() => expect(conn.last.message).toMatchObject({ t: 'ask.begin', id: B }))
    })

    it('denies with no passkey', async () => {
      const { conn, user } = await setup({ asks: [ask(A)], verify: true })
      await user.click(screen.getByRole('button', { name: 'Deny' }))
      expect(conn.last.message).toMatchObject({ t: 'ask.answer', allow: false })
      expect(conn.asserted).toEqual([])
    })

    it('says so, and approves nothing, when the passkey check is cancelled or does not work', async () => {
      const { conn, user } = await setup({ asks: [ask(A)], verify: true })
      conn.assertFailure = new PasskeyError('cancelled')
      await user.click(screen.getByRole('button', { name: 'Approve' }))
      await begin(conn, 'r2')
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent('cancelled. Nothing was approved'),
      )
      conn.assertFailure = new PasskeyError('failed')
      await user.click(screen.getByRole('button', { name: 'Approve' }))
      await begin(conn, 'r3')
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('did not work'))
      expect(conn.waiting.some((entry) => entry.message.t === 'ask.approve')).toBe(false)
    })

    it('says so when the laptop refuses the assertion or gives no challenge', async () => {
      const { conn, user } = await setup({ asks: [ask(A)], verify: true })
      await user.click(screen.getByRole('button', { name: 'Approve' }))
      await act(async () => conn.last.resolve({ t: 'ok', re: 'r2' }))
      expect(await screen.findByRole('status')).toHaveTextContent('no longer waiting')
      await user.click(screen.getByRole('button', { name: 'Approve' }))
      await begin(conn, 'r3')
      await vi.waitFor(() => expect(conn.last.message.t).toBe('ask.approve'))
      await act(async () => conn.last.reject(new Error('passkey_failed')))
      expect(await screen.findByRole('status')).toHaveTextContent('no longer waiting')
    })

    it('starts the passkey check only when Approve is tapped in the dialog, after a tap on the notification', async () => {
      const { conn, user } = await setup({
        asks: [ask(A)],
        intent: { ask: A, answer: 'allow' },
        verify: true,
      })
      expect(conn.waiting).toHaveLength(1)
      expect(conn.asserted).toEqual([])
      await user.click(screen.getByRole('button', { name: 'Approve' }))
      expect(conn.last.message).toEqual({ t: 'ask.begin', re: 'r2', id: A })
    })
  })
})
