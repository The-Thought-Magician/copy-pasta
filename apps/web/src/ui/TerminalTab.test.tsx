import { MAX_TEXT, randomId } from '@copy-pasta/protocol'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { FakeViewport, fakeTerminals } from '../../test/fake-terminal.ts'
import { RequestError } from '../net/connection.ts'
import { LEAVE_SCROLLBACK } from '../terminal/keys.ts'
import { TerminalTab } from './TerminalTab.tsx'

const ID = randomId()
const OTHER = randomId()

function setup(options: { terms?: { id: string; shell: 'zsh' | 'powershell' }[] } = {}) {
  const conn = new FakeConnection()
  conn.snapshot = { ...conn.snapshot, terms: options.terms ?? [] }
  const terminals = fakeTerminals()
  const viewport = new FakeViewport()
  const clipboard = { readText: vi.fn(async () => 'pasted text') }
  const view = render(
    <TerminalTab
      conn={conn}
      createTerminal={terminals.create}
      viewport={viewport}
      clipboard={clipboard}
      visible
    />,
  )
  return { conn, terminals, viewport, clipboard, view, user: userEvent.setup() }
}

async function openNew(s: ReturnType<typeof setup>, shell = 'zsh') {
  await s.user.click(
    screen.getByRole('button', { name: shell === 'zsh' ? 'New zsh' : 'New PowerShell' }),
  )
  await act(async () => s.conn.last.resolve({ t: 'term.opened', re: 'r1', id: ID }))
  await screen.findByRole('toolbar', { name: 'Terminal keys' })
}

const inputs = (conn: FakeConnection) =>
  conn.sent.flatMap((m) => (m.t === 'term.input' ? [m.data] : []))

// encodeURIComponent throws on a lone surrogate.
function wellFormed(text: string): boolean {
  try {
    encodeURIComponent(text)
    return true
  } catch {
    return false
  }
}

describe('the list', () => {
  it('offers both shells and lists running sessions', () => {
    setup({
      terms: [
        { id: ID, shell: 'zsh' },
        { id: OTHER, shell: 'powershell' },
      ],
    })
    expect(screen.getByRole('button', { name: 'New zsh' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New PowerShell' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open zsh 1' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open PowerShell 2' })).toBeInTheDocument()
  })

  it('says when there are no sessions', () => {
    setup()
    expect(screen.getByText('No terminals are running.')).toBeInTheDocument()
  })

  it('closes a session only after confirmation', async () => {
    const s = setup({ terms: [{ id: ID, shell: 'zsh' }] })
    await s.user.click(screen.getByRole('button', { name: 'Close zsh 1' }))
    expect(screen.getByRole('alertdialog', { name: 'Close this terminal?' })).toHaveTextContent(
      'Programs running in it stop',
    )
    await s.user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(s.conn.sent).toEqual([])
    await s.user.click(screen.getByRole('button', { name: 'Close zsh 1' }))
    await s.user.click(screen.getByRole('button', { name: 'Close terminal' }))
    expect(s.conn.sent).toEqual([{ t: 'term.kill', id: ID }])
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})

describe('opening and using a terminal', () => {
  it('opens a shell at the screen size and shows the key row', async () => {
    const s = setup()
    await openNew(s, 'powershell')
    expect(s.conn.waiting[0]?.message).toEqual({
      t: 'term.open',
      re: 'r1',
      shell: 'powershell',
      cols: 80,
      rows: 24,
    })
    expect(s.terminals.created).toHaveLength(1)
    const bar = screen.getByRole('toolbar', { name: 'Terminal keys' })
    for (const name of [
      'Esc',
      'Tab',
      'Ctrl',
      'Up',
      'Down',
      'Left',
      'Right',
      'Pipe',
      'Slash',
      'Tilde',
      'Dash',
      'Paste',
    ]) {
      expect(within(bar).getByRole('button', { name })).toBeInTheDocument()
    }
  })

  it('sends typed input and writes output for this session only', async () => {
    const s = setup()
    await openNew(s)
    s.terminals.last.type('ls\r')
    expect(inputs(s.conn)).toEqual(['ls\r'])
    act(() => s.conn.emit({ t: 'term.output', id: ID, data: 'file.txt' }))
    act(() => s.conn.emit({ t: 'term.output', id: OTHER, data: 'nope' }))
    act(() => s.conn.emit({ t: 'ok', re: 'x' }))
    expect(s.terminals.last.written).toEqual(['file.txt'])
  })

  it('ignores typing until the shell has opened', async () => {
    const s = setup()
    await s.user.click(screen.getByRole('button', { name: 'New zsh' }))
    s.terminals.last.type('x')
    expect(inputs(s.conn)).toEqual([])
  })

  it('says when the session ends and stops sending', async () => {
    const s = setup()
    await openNew(s)
    act(() => s.conn.emit({ t: 'term.exit', id: ID }))
    expect(await screen.findByText('This session has ended.')).toBeInTheDocument()
    act(() => s.conn.emit({ t: 'term.exit', id: OTHER }))
    s.terminals.last.type('x')
    expect(inputs(s.conn)).toEqual([])
  })

  it('shows why a shell could not be opened and goes back', async () => {
    const s = setup()
    await s.user.click(screen.getByRole('button', { name: 'New zsh' }))
    await act(async () => s.conn.last.reject(new RequestError('tmux', 'tmux is not installed.')))
    expect(await screen.findByRole('alert')).toHaveTextContent('tmux is not installed.')
    await s.user.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('button', { name: 'New zsh' })).toBeInTheDocument()
    expect(s.terminals.last.disposed).toBe(true)
  })

  it('treats an unexpected reply as an error', async () => {
    const s = setup()
    await s.user.click(screen.getByRole('button', { name: 'New zsh' }))
    await act(async () => s.conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')
  })

  it('attaches to a running session', async () => {
    const s = setup({ terms: [{ id: ID, shell: 'zsh' }] })
    await s.user.click(screen.getByRole('button', { name: 'Open zsh 1' }))
    expect(s.conn.last.message).toEqual({ t: 'term.attach', re: 'r1', id: ID, cols: 80, rows: 24 })
    await act(async () => s.conn.last.resolve({ t: 'ok', re: 'r1' }))
    s.terminals.last.type('x')
    s.terminals.last.type('y')
    expect(inputs(s.conn)).toEqual([LEAVE_SCROLLBACK, 'x', 'y'])
  })

  it('leaves tmux copy mode before the first input after a swipe', async () => {
    const s = setup()
    await openNew(s)
    s.terminals.last.type('a')
    s.terminals.last.markScrolled()
    s.terminals.last.type('b')
    s.terminals.last.type('c')
    expect(inputs(s.conn)).toEqual(['a', LEAVE_SCROLLBACK, 'b', 'c'])
  })

  it('does not leave copy mode for the mouse reports of a swipe', async () => {
    const s = setup()
    await openNew(s)
    s.terminals.last.markScrolled()
    s.terminals.last.type('\u001b[<64;10;5M')
    s.terminals.last.type('\u001b[<64;10;5M')
    s.terminals.last.type('a')
    expect(inputs(s.conn)).toEqual(['\u001b[<64;10;5M', '\u001b[<64;10;5M', LEAVE_SCROLLBACK, 'a'])
  })

  it('leaves copy mode before the first input after a reconnect', async () => {
    const s = setup()
    await openNew(s)
    act(() => s.conn.set({ status: 'connecting' }))
    act(() => s.conn.set({ status: 'connected', epoch: 2 }))
    s.terminals.last.type('a')
    expect(inputs(s.conn)).toEqual([LEAVE_SCROLLBACK, 'a'])
  })

  it('shows why attaching failed', async () => {
    const s = setup({ terms: [{ id: ID, shell: 'zsh' }] })
    await s.user.click(screen.getByRole('button', { name: 'Open zsh 1' }))
    await act(async () => s.conn.last.reject(new RequestError('gone', 'That session is gone.')))
    expect(await screen.findByRole('alert')).toHaveTextContent('That session is gone.')
  })

  it('detaches and goes back to the list', async () => {
    const s = setup()
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Back' }))
    expect(s.conn.sent.at(-1)).toEqual({ t: 'term.detach', id: ID })
    expect(screen.getByRole('button', { name: 'New zsh' })).toBeInTheDocument()
    expect(s.terminals.last.disposed).toBe(true)
  })

  it('goes back without detaching when nothing was opened', async () => {
    const s = setup()
    await s.user.click(screen.getByRole('button', { name: 'New zsh' }))
    await s.user.click(screen.getByRole('button', { name: 'Back' }))
    expect(s.conn.sent).toEqual([])
  })

  it('closes the session after confirmation', async () => {
    const s = setup()
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Close this terminal' }))
    await s.user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(s.conn.sent.filter((m) => m.t === 'term.kill')).toEqual([])
    await s.user.click(screen.getByRole('button', { name: 'Close this terminal' }))
    await s.user.click(screen.getByRole('button', { name: 'Close terminal' }))
    expect(s.conn.sent.at(-1)).toEqual({ t: 'term.kill', id: ID })
    expect(screen.getByRole('button', { name: 'New zsh' })).toBeInTheDocument()
  })

  it('releases the terminal when the tab goes away', async () => {
    const s = setup()
    await openNew(s)
    s.view.unmount()
    expect(s.terminals.last.disposed).toBe(true)
  })
})

describe('the key row', () => {
  it.each([
    ['Esc', '\u001b'],
    ['Tab', '\t'],
    ['Up', '\u001b[A'],
    ['Down', '\u001b[B'],
    ['Left', '\u001b[D'],
    ['Right', '\u001b[C'],
    ['Pipe', '|'],
    ['Slash', '/'],
    ['Tilde', '~'],
    ['Dash', '-'],
  ])('%s sends its sequence and keeps the keyboard', async (name, data) => {
    const s = setup()
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name }))
    expect(inputs(s.conn)).toEqual([data])
    expect(s.terminals.last.focused).toBeGreaterThan(0)
  })

  it('Ctrl is sticky for the next key only', async () => {
    const s = setup()
    await openNew(s)
    const ctrl = screen.getByRole('button', { name: 'Ctrl' })
    expect(ctrl).toHaveAttribute('aria-pressed', 'false')
    await s.user.click(ctrl)
    expect(ctrl).toHaveAttribute('aria-pressed', 'true')
    act(() => s.terminals.last.type('c'))
    expect(inputs(s.conn)).toEqual(['\u0003'])
    expect(ctrl).toHaveAttribute('aria-pressed', 'false')
    act(() => s.terminals.last.type('c'))
    expect(inputs(s.conn)).toEqual(['\u0003', 'c'])
  })

  it('Ctrl can be turned off again, and is spent on a key it cannot change', async () => {
    const s = setup()
    await openNew(s)
    const ctrl = screen.getByRole('button', { name: 'Ctrl' })
    await s.user.click(ctrl)
    await s.user.click(ctrl)
    expect(ctrl).toHaveAttribute('aria-pressed', 'false')
    await s.user.click(ctrl)
    await s.user.click(screen.getByRole('button', { name: 'Pipe' }))
    expect(inputs(s.conn)).toEqual(['|'])
    expect(ctrl).toHaveAttribute('aria-pressed', 'false')
  })

  it('pastes from the clipboard', async () => {
    const s = setup()
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Paste' }))
    await waitFor(() => expect(inputs(s.conn)).toEqual(['pasted text']))
  })

  it('pastes through the terminal so a multi-line paste is one piece of input', async () => {
    const s = setup()
    await openNew(s)
    s.clipboard.readText.mockResolvedValueOnce('one\ntwo\n')
    await s.user.click(screen.getByRole('button', { name: 'Paste' }))
    await waitFor(() => expect(s.terminals.last.pasted).toEqual(['one\ntwo\n']))
    expect(inputs(s.conn)).toEqual(['one\ntwo\n'])
  })

  it('does not let sticky Ctrl change pasted text, and keeps Ctrl for the next key', async () => {
    const s = setup()
    await openNew(s)
    const ctrl = screen.getByRole('button', { name: 'Ctrl' })
    await s.user.click(ctrl)
    s.clipboard.readText.mockResolvedValueOnce('c')
    await s.user.click(screen.getByRole('button', { name: 'Paste' }))
    await waitFor(() => expect(inputs(s.conn)).toEqual(['c']))
    expect(ctrl).toHaveAttribute('aria-pressed', 'true')
    act(() => s.terminals.last.type('c'))
    expect(inputs(s.conn)).toEqual(['c', '\u0003'])
  })

  it('splits input that is too long for one message, whoever typed it', async () => {
    const s = setup()
    await openNew(s)
    const text = '\u{1F600}'.repeat(20_000)
    act(() => s.terminals.last.type(text))
    const sent = inputs(s.conn)
    expect(sent.join('')).toBe(text)
    expect(sent.length).toBeGreaterThan(1)
    for (const piece of sent) {
      expect(new TextEncoder().encode(piece).length).toBeLessThanOrEqual(MAX_TEXT)
      expect(wellFormed(piece)).toBe(true)
    }
  })

  it('says when the clipboard cannot be read', async () => {
    const s = setup()
    await openNew(s)
    s.clipboard.readText.mockRejectedValueOnce(new Error('denied'))
    await s.user.click(screen.getByRole('button', { name: 'Paste' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not read the clipboard. Allow pasting and try again.',
    )
  })
})

describe('size and connection', () => {
  it('sends a resize only when the size changed', async () => {
    const s = setup()
    await openNew(s)
    s.viewport.change(400)
    expect(s.conn.sent.filter((m) => m.t === 'term.resize')).toEqual([])
    s.terminals.last.size = { cols: 80, rows: 10 }
    s.viewport.change(300)
    expect(s.conn.sent.at(-1)).toEqual({ t: 'term.resize', id: ID, cols: 80, rows: 10 })
    s.viewport.change(300)
    expect(s.conn.sent.filter((m) => m.t === 'term.resize')).toHaveLength(1)
  })

  it('does not send a resize before the shell has opened', async () => {
    const s = setup()
    await s.user.click(screen.getByRole('button', { name: 'New zsh' }))
    s.terminals.last.size = { cols: 70, rows: 20 }
    s.viewport.change(200)
    expect(s.conn.sent).toEqual([])
  })

  it('fits again when the tab is shown, and stops listening when hidden', async () => {
    const conn = new FakeConnection()
    const terminals = fakeTerminals()
    const viewport = new FakeViewport()
    const clipboard = { readText: async () => '' }
    const view = render(
      <TerminalTab
        conn={conn}
        createTerminal={terminals.create}
        viewport={viewport}
        clipboard={clipboard}
        visible={false}
      />,
    )
    await userEvent.setup().click(screen.getByRole('button', { name: 'New zsh' }))
    const fitsHidden = terminals.last.fits
    expect(viewport.listeners.size).toBe(0)
    view.rerender(
      <TerminalTab
        conn={conn}
        createTerminal={terminals.create}
        viewport={viewport}
        clipboard={clipboard}
        visible
      />,
    )
    expect(terminals.last.fits).toBeGreaterThan(fitsHidden)
    expect(viewport.listeners.size).toBe(1)
  })

  it('attaches again by itself after a reconnect', async () => {
    const s = setup()
    await openNew(s)
    act(() => s.conn.set({ status: 'connecting' }))
    expect(s.conn.waiting).toHaveLength(1)
    act(() => s.conn.set({ status: 'connected', epoch: 2 }))
    expect(s.conn.last.message).toEqual({ t: 'term.attach', re: 'r2', id: ID, cols: 80, rows: 24 })
    await act(async () => s.conn.last.resolve({ t: 'ok', re: 'r2' }))
    act(() => s.conn.set({ unlocking: false }))
    expect(s.conn.waiting).toHaveLength(2)
  })

  it('clears an earlier problem when it attaches again', async () => {
    const s = setup({ terms: [{ id: ID, shell: 'zsh' }] })
    await s.user.click(screen.getByRole('button', { name: 'Open zsh 1' }))
    await act(async () =>
      s.conn.last.reject(new RequestError('lost', 'The laptop is not connected.')),
    )
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    act(() => s.conn.set({ epoch: 2 }))
    await act(async () => s.conn.last.resolve({ t: 'ok', re: 'r2' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows why re-attaching failed', async () => {
    const s = setup()
    await openNew(s)
    act(() => s.conn.set({ epoch: 2 }))
    await act(async () => s.conn.last.reject(new RequestError('gone', 'That session ended.')))
    expect(await screen.findByRole('alert')).toHaveTextContent('That session ended.')
  })
})
