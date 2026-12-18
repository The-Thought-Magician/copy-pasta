import { type Ask, approveChallenge, approveSessionChallenge } from '@copy-pasta/protocol'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useSyncExternalStore } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { createIntentStore, type Intent, type IntentStore } from '../intent.ts'
import { PasskeyError } from '../net/passkey.ts'
import { AskPrompt, ago } from './AskPrompt.tsx'
import { useAsks } from './useAsks.ts'
import { WaitingBanner } from './WaitingBanner.tsx'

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

function Harness({
  conn,
  intent,
  now,
}: {
  conn: FakeConnection
  intent: IntentStore
  now?: (() => number) | undefined
}) {
  const status = useSyncExternalStore(conn.subscribe, conn.getSnapshot).status
  const asks = useAsks(conn, intent, status === 'connected')
  return (
    <>
      <WaitingBanner asks={asks.all} onReview={asks.review} />
      <AskPrompt conn={conn} asks={asks} now={now} />
    </>
  )
}

async function setup(
  options: {
    asks?: Ask[]
    intent?: Intent
    connected?: boolean
    verify?: boolean
    session?: boolean
    now?: (() => number) | undefined
  } = {},
) {
  const conn = new FakeConnection()
  if (options.verify) conn.snapshot = { ...conn.snapshot, features: ['approve', 'approve.verify'] }
  if (options.session)
    conn.snapshot = { ...conn.snapshot, features: ['approve', 'approve.verify', 'approve.session'] }
  if (options.connected === false) conn.snapshot = { ...conn.snapshot, status: 'locked' }
  const intent = createIntentStore(options.intent)
  const view = render(<Harness conn={conn} intent={intent} now={options.now} />)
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
    await setup({ asks: [ask(A, { label: null, term: null, detail: '' })], session: true })
    expect(screen.getByRole('heading')).toHaveTextContent(/^Claude Code wants to use Bash$/)
    expect(document.querySelector('.approve-first')).toBeNull()
    expect(screen.queryByRole('button', { name: /until it ends/ })).toBeNull()
  })

  it('shows the laptop, the terminal and how long ago, and folds the rest of a long request', async () => {
    const now = vi.fn(() => 1 + 2 * 60_000)
    await setup({ asks: [ask(A, { detail: 'npm test\nline two\nline three' })], now })
    expect(document.querySelector('.approve-meta')).toHaveTextContent('LAPTOP · zsh 2 · 2 min ago')
    expect(document.querySelector('.approve-first')).toHaveTextContent(/^npm test$/)
    expect(document.querySelector('.approve-more')).toBeNull()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Show all' }))
    expect(document.querySelector('.approve-more')?.textContent).toBe('line two\nline three')
    await user.click(screen.getByRole('button', { name: 'Hide' }))
    expect(document.querySelector('.approve-more')).toBeNull()
  })

  it('updates how long ago while the sheet is open', async () => {
    vi.useFakeTimers()
    try {
      let clock = 1
      const conn = new FakeConnection()
      render(<Harness conn={conn} intent={createIntentStore()} now={() => clock} />)
      await act(async () => conn.last.resolve({ t: 'ask.list', re: 'r1', asks: [ask(A)] }))
      expect(document.querySelector('.approve-meta')).toHaveTextContent('just now')
      clock = 1 + 3 * 60_000
      act(() => vi.advanceTimersByTime(30_000))
      expect(document.querySelector('.approve-meta')).toHaveTextContent('3 min ago')
    } finally {
      vi.useRealTimers()
    }
  })

  it('says minutes and hours, never a negative time', () => {
    expect(ago(-5)).toBe('just now')
    expect(ago(59_000)).toBe('just now')
    expect(ago(60_000)).toBe('1 min ago')
    expect(ago(59 * 60_000)).toBe('59 min ago')
    expect(ago(150 * 60_000)).toBe('2 h ago')
  })

  it('shows the waiting bar for put-off questions, and Review brings them back', async () => {
    const { user } = await setup({ asks: [ask(A)] })
    expect(screen.getByText('Claude needs you in zsh 2')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Later' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Review' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('closes the sheet like Later when the owner taps outside it', async () => {
    const { user } = await setup({ asks: [ask(A)] })
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('adds a new question and drops one that is gone', async () => {
    const { conn } = await setup()
    act(() => conn.emit({ t: 'ask.new', ask: ask(A) }))
    act(() => conn.emit({ t: 'ask.new', ask: ask(A) }))
    act(() => conn.emit({ t: 'ask.new', ask: ask(B, { tool: 'Edit' }) }))
    expect(document.querySelector('.approve-meta')).toHaveTextContent('1 of 2')
    expect(screen.getByRole('heading')).toHaveTextContent('Bash')
    act(() => conn.emit({ t: 'ask.gone', id: A }))
    expect(screen.getByRole('heading')).toHaveTextContent('Edit')
    expect(document.querySelector('.approve-meta')).not.toHaveTextContent(' of ')
    act(() => conn.emit({ t: 'ok', re: 'x' }))
    expect(screen.getAllByRole('heading')).toHaveLength(1)
  })

  it('is a modal dialog with the focus in it, and shows the next question after Later', async () => {
    const { user } = await setup({ asks: [ask(A), ask(B, { tool: 'Edit' })] })
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    expect(dialog).toHaveAccessibleName(/Bash/)
    await user.click(screen.getByRole('button', { name: 'Later' }))
    expect(screen.getByRole('dialog')).toHaveAccessibleName(/Edit/)
    await user.click(screen.getByRole('button', { name: 'Later' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps a question that arrived before the list', async () => {
    const conn = new FakeConnection()
    render(<Harness conn={conn} intent={createIntentStore()} />)
    act(() => conn.emit({ t: 'ask.new', ask: ask(B) }))
    await act(async () => conn.last.resolve({ t: 'ask.list', re: 'r1', asks: [ask(A), ask(B)] }))
    expect(document.querySelector('.approve-meta')).toHaveTextContent('1 of 2')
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

  it('hides what happened after four seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { conn, user } = await setup({ asks: [ask(A)] })
      await user.click(screen.getByRole('button', { name: 'Approve' }))
      await act(async () => conn.last.resolve({ t: 'ok', re: 'r2' }))
      expect(await screen.findByRole('status')).toHaveTextContent('Approved.')
      await act(async () => vi.advanceTimersByTime(4100))
      expect(screen.queryByRole('status')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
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
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement)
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
    render(<Harness conn={conn} intent={intent} />)
    expect(conn.waiting).toHaveLength(1)
    expect(intent.get()).toEqual({ ask: A, answer: 'allow' })
  })

  it('clears the list when the phone locks, and ignores a list that comes late', async () => {
    const { conn } = await setup({ asks: [ask(A)] })
    act(() => conn.set({ status: 'locked' }))
    expect(screen.queryByRole('heading')).toBeNull()
    const late = new FakeConnection()
    const view = render(<Harness conn={late} intent={createIntentStore()} />)
    view.unmount()
    await act(async () => late.last.resolve({ t: 'ask.list', re: 'r1', asks: [ask(A)] }))
    await act(async () => late.last.resolve({ t: 'ok', re: 'r1' }))
  })

  it('stays empty when the laptop does not answer or answers with something else', async () => {
    const conn = new FakeConnection()
    const view = render(<Harness conn={conn} intent={createIntentStore()} />)
    await act(async () => conn.last.reject(new Error('timeout')))
    expect(view.container).toBeEmptyDOMElement()
    const other = new FakeConnection()
    const second = render(<Harness conn={other} intent={createIntentStore()} />)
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
      const expectedChallenge = await approveChallenge(A, NONCE)
      await vi.waitFor(() => expect(conn.asserted).toEqual([expectedChallenge]))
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

    it('allows the tool in the terminal until it ends, with its own passkey challenge', async () => {
      const { conn, user } = await setup({ asks: [ask(A)], session: true })
      await user.click(screen.getByRole('button', { name: 'Allow Bash in zsh 2 until it ends' }))
      await begin(conn, 'r2')
      const expectedSessionChallenge = await approveSessionChallenge(A, NONCE)
      await vi.waitFor(() => expect(conn.asserted).toEqual([expectedSessionChallenge]))
      await vi.waitFor(() => expect(conn.last.message.t).toBe('ask.session'))
      expect(conn.last.message).toMatchObject({ t: 'ask.session', re: 'r3', id: A })
      await act(async () => conn.last.resolve({ t: 'ok', re: 'r3' }))
      expect(await screen.findByRole('status')).toHaveTextContent(
        'Allowed Bash in zsh 2 until it ends.',
      )
    })

    it('names the terminal as this terminal when it has no label', async () => {
      await setup({ asks: [ask(A, { label: null })], session: true })
      expect(
        screen.getByRole('button', { name: 'Allow Bash in this terminal until it ends' }),
      ).toBeInTheDocument()
      expect(screen.getByRole('heading')).toHaveTextContent(/^Claude Code wants to use Bash$/)
    })

    it('hides the session button when the laptop does not list approve.session', async () => {
      await setup({ asks: [ask(A)], verify: true })
      expect(screen.queryByRole('button', { name: /until it ends/ })).toBeNull()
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
