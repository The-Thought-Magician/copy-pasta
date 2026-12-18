import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { FakeScheduler } from '../../test/scheduler.ts'
import { ConnectionLostError, RequestError } from '../net/connection.ts'
import { ClipboardTab } from './ClipboardTab.tsx'

function setup() {
  const conn = new FakeConnection()
  const scheduler = new FakeScheduler()
  const clipboard = { writeText: vi.fn(async () => {}) }
  render(<ClipboardTab conn={conn} clipboard={clipboard} schedule={scheduler.schedule} visible />)
  return { conn, scheduler, clipboard, user: userEvent.setup() }
}

describe('sending', () => {
  it('sends the text and says so', async () => {
    const { conn, user } = setup()
    await user.type(screen.getByLabelText('Text to send'), 'hello there')
    await user.click(screen.getByRole('button', { name: 'Send to laptop' }))
    expect(conn.last.message).toEqual({
      t: 'clip.set',
      re: 'r1',
      text: 'hello there',
      secret: false,
    })
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Sent to the laptop.')
    expect(screen.getByLabelText('Text to send')).toHaveValue('hello there')
  })

  it('does not send an empty box', () => {
    setup()
    expect(screen.getByRole('button', { name: 'Send to laptop' })).toBeDisabled()
  })

  it('masks a password and clears the box after sending', async () => {
    const { conn, user } = setup()
    await user.type(screen.getByLabelText('Text to send'), 'hunter2')
    await user.click(screen.getByRole('switch', { name: 'Password' }))
    expect(screen.getByLabelText('Text to send')).toHaveAttribute('type', 'password')
    expect(screen.getByLabelText('Text to send')).toHaveValue('hunter2')
    await user.click(screen.getByRole('button', { name: 'Send to laptop' }))
    expect(conn.last.message).toMatchObject({ t: 'clip.set', text: 'hunter2', secret: true })
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(await screen.findByLabelText('Text to send')).toHaveValue('')
  })

  it('shows the text again when the password switch is turned off', async () => {
    const { user } = setup()
    await user.type(screen.getByLabelText('Text to send'), 'abc')
    const toggle = screen.getByRole('switch', { name: 'Password' })
    await user.click(toggle)
    await user.click(toggle)
    expect(screen.getByLabelText('Text to send').tagName).toBe('TEXTAREA')
  })

  it('keeps the password when sending fails', async () => {
    const { conn, user } = setup()
    await user.click(screen.getByRole('switch', { name: 'Password' }))
    await user.type(screen.getByLabelText('Text to send'), 'pw')
    await user.click(screen.getByRole('button', { name: 'Send to laptop' }))
    await act(async () => conn.last.reject(new RequestError('denied', 'The laptop said no.')))
    expect(await screen.findByRole('alert')).toHaveTextContent('The laptop said no.')
    expect(screen.getByLabelText('Text to send')).toHaveValue('pw')
  })

  it('says when the laptop is not connected', async () => {
    const { conn, user } = setup()
    await user.type(screen.getByLabelText('Text to send'), 'x')
    await user.click(screen.getByRole('button', { name: 'Send to laptop' }))
    await act(async () => conn.last.reject(new ConnectionLostError()))
    expect(await screen.findByRole('alert')).toHaveTextContent('The laptop is not connected')
  })

  it('refuses text over 64 KB without sending it', async () => {
    const { conn, user } = setup()
    await user.click(screen.getByLabelText('Text to send'))
    await user.paste('é'.repeat(33_000))
    await user.click(screen.getByRole('button', { name: 'Send to laptop' }))
    expect(conn.waiting).toEqual([])
    expect(screen.getByRole('alert')).toHaveTextContent('Too long. The limit is 64 KB.')
  })

  it('disables the button while a request is running', async () => {
    const { conn, user } = setup()
    await user.type(screen.getByLabelText('Text to send'), 'x')
    await user.click(screen.getByRole('button', { name: 'Send to laptop' }))
    expect(screen.getByRole('button', { name: 'Sending' })).toBeDisabled()
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r1' }))
  })
})

describe('receiving', () => {
  it('gets text and copies it', async () => {
    const { conn, clipboard, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Get from laptop' }))
    expect(conn.last.message).toEqual({ t: 'clip.get', re: 'r1' })
    await act(async () =>
      conn.last.resolve({ t: 'clip.value', re: 'r1', text: 'from the laptop', secret: false }),
    )
    expect(await screen.findByText('from the laptop')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(clipboard.writeText).toHaveBeenCalledWith('from the laptop')
    expect(await screen.findByRole('status')).toHaveTextContent('Copied.')
  })

  it('says when copying is not allowed', async () => {
    const { conn, clipboard, user } = setup()
    clipboard.writeText.mockRejectedValueOnce(new Error('denied'))
    await user.click(screen.getByRole('button', { name: 'Get from laptop' }))
    await act(async () =>
      conn.last.resolve({ t: 'clip.value', re: 'r1', text: 'abc', secret: false }),
    )
    await user.click(await screen.findByRole('button', { name: 'Copy' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not copy. Select the text and copy it by hand.',
    )
  })

  it('shows a request error', async () => {
    const { conn, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Get from laptop' }))
    await act(async () =>
      conn.last.reject(new RequestError('empty', 'The laptop clipboard is empty.')),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('The laptop clipboard is empty.')
  })

  it('treats an unexpected reply as an error', async () => {
    const { conn, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Get from laptop' }))
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')
  })

  it('keeps a password masked until Show, and drops it after 60 seconds', async () => {
    const { conn, scheduler, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Get from laptop' }))
    await act(async () =>
      conn.last.resolve({ t: 'clip.value', re: 'r1', text: 'tr0ub4dor', secret: true }),
    )
    expect(await screen.findByText('••••••••')).toBeInTheDocument()
    expect(screen.queryByText('tr0ub4dor')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Show' }))
    expect(screen.getByText('tr0ub4dor')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Hide' }))
    expect(screen.queryByText('tr0ub4dor')).toBeNull()

    expect(scheduler.pending.map((job) => job.ms)).toEqual([60_000])
    await act(async () => scheduler.fire())
    expect(screen.queryByRole('button', { name: 'Show' })).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent(
      'The password was cleared from this screen.',
    )
  })

  it('can copy a masked password without showing it', async () => {
    const { conn, clipboard, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Get from laptop' }))
    await act(async () =>
      conn.last.resolve({ t: 'clip.value', re: 'r1', text: 'pw', secret: true }),
    )
    await user.click(await screen.findByRole('button', { name: 'Copy' }))
    expect(clipboard.writeText).toHaveBeenCalledWith('pw')
  })

  it('restarts the 60 seconds for a new password and cancels the old timer', async () => {
    const { conn, scheduler, user } = setup()
    for (const text of ['one', 'two']) {
      await user.click(screen.getByRole('button', { name: 'Get from laptop' }))
      await act(async () =>
        conn.last.resolve({ t: 'clip.value', re: `r${conn.waiting.length}`, text, secret: true }),
      )
      await screen.findByRole('button', { name: 'Show' })
    }
    expect(scheduler.pending).toHaveLength(1)
  })

  it('drops the timer when a plain text arrives after a password', async () => {
    const { conn, scheduler, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Get from laptop' }))
    await act(async () =>
      conn.last.resolve({ t: 'clip.value', re: 'r1', text: 'pw', secret: true }),
    )
    await screen.findByRole('button', { name: 'Show' })
    await user.click(screen.getByRole('button', { name: 'Get from laptop' }))
    await act(async () =>
      conn.last.resolve({ t: 'clip.value', re: 'r2', text: 'plain', secret: false }),
    )
    await screen.findByText('plain')
    expect(scheduler.pending).toEqual([])
  })

  it('shows text the laptop pushes, but not the answer to its own request twice', async () => {
    const { conn } = setup()
    act(() => conn.emit({ t: 'clip.value', text: 'pushed text', secret: false }))
    expect(await screen.findByText('pushed text')).toBeInTheDocument()
    expect(screen.getByText('Sent by the laptop')).toBeInTheDocument()
    act(() => conn.emit({ t: 'clip.value', re: 'r9', text: 'answer', secret: false }))
    expect(screen.queryByText('answer')).toBeNull()
    act(() => conn.emit({ t: 'ok', re: 'x' }))
    expect(screen.getByText('pushed text')).toBeInTheDocument()
  })

  it('masks a pushed password too', async () => {
    const { conn, scheduler } = setup()
    act(() => conn.emit({ t: 'clip.value', text: 'secret!', secret: true }))
    expect(await screen.findByText('••••••••')).toBeInTheDocument()
    expect(scheduler.pending.map((job) => job.ms)).toEqual([60_000])
  })

  it('cancels its timer when it goes away', async () => {
    const conn = new FakeConnection()
    const scheduler = new FakeScheduler()
    const view = render(
      <ClipboardTab
        conn={conn}
        clipboard={{ writeText: async () => {} }}
        schedule={scheduler.schedule}
        visible
      />,
    )
    act(() => conn.emit({ t: 'clip.value', text: 'x', secret: true }))
    view.unmount()
    expect(scheduler.pending).toEqual([])
  })
})

describe('history', () => {
  it('offers Show history under Get from laptop and asks nothing until it is tapped', () => {
    const { conn } = setup()
    const buttons = screen.getAllByRole('button').map((button) => button.textContent)
    expect(buttons.indexOf('Show history')).toBe(buttons.indexOf('Get from laptop') + 1)
    expect(conn.waiting).toEqual([])
  })

  it('shows the history that was asked for', async () => {
    const { conn, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Show history' }))
    expect(conn.last.message).toEqual({ t: 'clip.history', re: 'r1' })
    await act(async () =>
      conn.last.resolve({ t: 'clip.list', re: 'r1', state: 'available', items: [] }),
    )
    expect(screen.getByText('The history is empty.')).toBeInTheDocument()
  })
})

describe('open on laptop', () => {
  function render2(canOpenLinks: boolean) {
    const conn = new FakeConnection()
    render(
      <ClipboardTab
        conn={conn}
        clipboard={{ writeText: async () => {} }}
        schedule={new FakeScheduler().schedule}
        visible
        canOpenLinks={canOpenLinks}
      />,
    )
  }

  it('shows the section under "Send to laptop" when the laptop can open links', () => {
    render2(true)
    const headings = screen.getAllByRole('heading').map((heading) => heading.textContent)
    expect(headings.slice(0, 3)).toEqual(['Send to laptop', 'Open on laptop', 'From laptop'])
  })

  it('hides it otherwise, so an older laptop is never asked', () => {
    render2(false)
    expect(screen.queryByText('Open on laptop')).toBeNull()
    expect(screen.queryByLabelText('Link to open')).toBeNull()
  })
})
