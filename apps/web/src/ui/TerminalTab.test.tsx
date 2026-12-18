import { MAX_TEXT, randomId, type SystemInfo } from '@copy-pasta/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { FakeViewport, fakeTerminals } from '../../test/fake-terminal.ts'
import { RequestError } from '../net/connection.ts'
import type { SavedCommand } from '../storage.ts'
import { LEAVE_SCROLLBACK } from '../terminal/keys.ts'
import { TerminalTab } from './TerminalTab.tsx'

const NO_COMMANDS = { load: async () => [], save: async () => {} }

const ID = randomId()
const OTHER = randomId()

function setup(
  options: {
    terms?: { id: string; shell: 'zsh' | 'powershell' }[]
    system?: SystemInfo
    termText?: boolean
    typed?: boolean
    saved?: SavedCommand[]
    laptopId?: string
  } = {},
) {
  const conn = new FakeConnection()
  conn.snapshot = {
    ...conn.snapshot,
    terms: options.terms ?? [],
    system: options.system,
    features: [
      'status',
      ...(options.termText ? ['term.text'] : []),
      ...(options.typed ? ['term.typed'] : []),
    ],
  }
  const terminals = fakeTerminals()
  const viewport = new FakeViewport()
  const clipboard = { readText: vi.fn(async () => 'pasted text'), writeText: vi.fn(async () => {}) }
  const commands = {
    load: vi.fn(async () => options.saved ?? []),
    save: vi.fn(async (_list: SavedCommand[]) => {}),
  }
  const view = render(
    <TerminalTab
      conn={conn}
      createTerminal={terminals.create}
      viewport={viewport}
      clipboard={clipboard}
      commands={commands}
      laptopId={options.laptopId}
      visible
    />,
  )
  return { conn, terminals, viewport, clipboard, commands, view, user: userEvent.setup() }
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

  it('says when there are no sessions and offers to open one', async () => {
    const s = setup()
    expect(screen.getByText('No terminals open.')).toBeInTheDocument()
    await s.user.click(screen.getByRole('button', { name: 'Open terminal' }))
    expect(s.conn.last.message).toMatchObject({ t: 'term.open', shell: 'zsh' })
  })

  it('offers no Open terminal when the laptop has no shell', () => {
    setup({ system: { os: 'linux', power: [], shells: [] } })
    expect(screen.getByText('No terminals open.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open terminal' })).toBeNull()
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
    expect(
      within(bar)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual([
      'Esc',
      'Tab',
      'Ctrl',
      'Alt',
      'Shift',
      'Enter',
      'Left',
      'Down',
      'Up',
      'Right',
      'Slash',
      'Pipe',
      'Paste',
    ])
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
    await s.user.click(screen.getByRole('button', { name: 'More' }))
    await s.user.click(screen.getByRole('menuitem', { name: 'Close this terminal' }))
    await s.user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(s.conn.sent.filter((m) => m.t === 'term.kill')).toEqual([])
    await s.user.click(screen.getByRole('button', { name: 'More' }))
    await s.user.click(screen.getByRole('menuitem', { name: 'Close this terminal' }))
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
    ['Enter', '\r'],
    ['Left', '\u001b[D'],
    ['Down', '\u001b[B'],
    ['Up', '\u001b[A'],
    ['Right', '\u001b[C'],
    ['Slash', '/'],
    ['Pipe', '|'],
  ])('%s sends its sequence', async (name, data) => {
    const s = setup()
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name }))
    expect(inputs(s.conn)).toEqual([data])
  })

  it('a tap on a key does not take focus from the terminal', async () => {
    const s = setup()
    await openNew(s)
    const esc = screen.getByRole('button', { name: 'Esc' })
    await s.user.click(esc)
    expect(document.activeElement).not.toBe(esc)
    expect(s.terminals.last.focused).toBe(0)
  })

  it('turning a modifier on focuses the terminal, and the tap does not take focus', async () => {
    const s = setup()
    await openNew(s)
    vi.useFakeTimers({ toFake: ['Date'] })
    const ctrl = screen.getByRole('button', { name: 'Ctrl' })
    await s.user.click(ctrl)
    expect(document.activeElement).not.toBe(ctrl)
    expect(s.terminals.last.focused).toBe(1)
    vi.advanceTimersByTime(500)
    await s.user.click(ctrl)
    vi.useRealTimers()
    expect(s.terminals.last.focused).toBe(1)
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

  it('Ctrl can be turned off again', async () => {
    const s = setup()
    await openNew(s)
    vi.useFakeTimers({ toFake: ['Date'] })
    const ctrl = screen.getByRole('button', { name: 'Ctrl' })
    await s.user.click(ctrl)
    vi.advanceTimersByTime(500)
    await s.user.click(ctrl)
    vi.useRealTimers()
    expect(ctrl).toHaveAttribute('aria-pressed', 'false')
    act(() => s.terminals.last.type('1'))
    expect(inputs(s.conn)).toEqual(['1'])
  })

  it('shows the Ctrl letters in place of the arrows while Ctrl is on, and one tap sends one combination', async () => {
    const s = setup()
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Ctrl' }))
    const bar = screen.getByRole('toolbar', { name: 'Terminal keys' })
    expect(
      within(bar)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual([
      'Esc',
      'Tab',
      'Ctrl',
      'Alt',
      'Shift',
      'Enter',
      'Ctrl+C',
      'Ctrl+D',
      'Ctrl+Z',
      'Ctrl+L',
      'Ctrl+R',
      'Ctrl+O',
      'Ctrl+U',
    ])
    expect(screen.queryByRole('button', { name: 'Paste' })).toBeNull()
    await s.user.click(screen.getByRole('button', { name: 'Ctrl+D' }))
    expect(inputs(s.conn)).toEqual(['\u0004'])
    expect(screen.getByRole('button', { name: 'Ctrl' })).toHaveAttribute('aria-pressed', 'false')
  })

  describe('the Ctrl letters after a tap', () => {
    afterEach(() => vi.useRealTimers())

    async function ready() {
      const s = setup()
      await openNew(s)
      vi.useFakeTimers()
      const tap = (name: string) =>
        act(() => void fireEvent.click(screen.getByRole('button', { name })))
      const letters = () => screen.queryByRole('button', { name: 'Ctrl+D' }) !== null
      const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms))
      return { ...s, tap, letters, wait }
    }

    it('stay for two seconds with Ctrl spent, so the same letter can be tapped again', async () => {
      const s = await ready()
      s.tap('Ctrl')
      s.tap('Ctrl+D')
      expect(screen.getByRole('button', { name: 'Ctrl' })).toHaveAttribute('aria-pressed', 'false')
      expect(s.letters()).toBe(true)
      s.tap('Ctrl+D')
      s.tap('Ctrl+C')
      expect(inputs(s.conn)).toEqual(['\u0004', '\u0004', '\u0003'])
      s.wait(1999)
      expect(s.letters()).toBe(true)
      s.wait(1)
      expect(s.letters()).toBe(false)
      expect(screen.getByRole('button', { name: 'Left' })).toBeInTheDocument()
    })

    it('start the two seconds again with each tap', async () => {
      const s = await ready()
      s.tap('Ctrl')
      s.tap('Ctrl+D')
      s.wait(1500)
      s.tap('Ctrl+D')
      s.wait(1500)
      expect(s.letters()).toBe(true)
      s.wait(500)
      expect(s.letters()).toBe(false)
    })

    it('leave when a character is typed, and that character is plain', async () => {
      const s = await ready()
      s.tap('Ctrl')
      s.tap('Ctrl+D')
      act(() => s.terminals.last.type('c'))
      expect(inputs(s.conn)).toEqual(['\u0004', 'c'])
      expect(s.letters()).toBe(false)
    })

    it('leave when another toolbar key is tapped, and that key is plain', async () => {
      const s = await ready()
      s.tap('Ctrl')
      s.tap('Ctrl+D')
      s.tap('Esc')
      expect(inputs(s.conn)).toEqual(['\u0004', '\u001b'])
      expect(s.letters()).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('leave when Alt or Shift is tapped', async () => {
      const s = await ready()
      s.tap('Ctrl')
      s.tap('Ctrl+D')
      s.tap('Alt')
      expect(s.letters()).toBe(false)
      expect(screen.getByRole('button', { name: 'Alt' })).toHaveAttribute('aria-pressed', 'true')
    })

    it('stay when Ctrl is tapped, and Ctrl turns on', async () => {
      const s = await ready()
      s.tap('Ctrl')
      s.tap('Ctrl+D')
      s.tap('Ctrl')
      expect(screen.getByRole('button', { name: 'Ctrl' })).toHaveAttribute('aria-pressed', 'true')
      expect(s.letters()).toBe(true)
      s.wait(5000)
      expect(s.letters()).toBe(true)
      act(() => s.terminals.last.type('c'))
      expect(inputs(s.conn)).toEqual(['\u0004', '\u0003'])
    })

    it('stay through a report from xterm, which Ctrl does not touch', async () => {
      const s = await ready()
      s.tap('Ctrl')
      s.tap('Ctrl+D')
      act(() => s.terminals.last.type('\u001b[I'))
      expect(s.letters()).toBe(true)
      expect(inputs(s.conn)).toEqual(['\u0004', '\u001b[I'])
    })

    it('stop their timer when the terminal goes away', async () => {
      const s = await ready()
      s.tap('Ctrl')
      s.tap('Ctrl+D')
      expect(vi.getTimerCount()).toBe(1)
      s.view.unmount()
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe('a word the phone keyboard has not finished', () => {
    it('is sent first, unchanged, when a modifier is turned on, and the modifier takes the next character', async () => {
      const s = setup()
      await openNew(s)
      s.terminals.last.pending = 'dog'
      await s.user.click(screen.getByRole('button', { name: 'Ctrl' }))
      expect(inputs(s.conn)).toEqual(['dog'])
      expect(screen.getByRole('button', { name: 'Ctrl' })).toHaveAttribute('aria-pressed', 'true')
      expect(s.terminals.last.calls).toEqual(['settle', 'take false', 'take true'])
      act(() => s.terminals.last.type('d'))
      expect(inputs(s.conn)).toEqual(['dog', '\u0004'])
      expect(s.terminals.last.calls).toEqual(['settle', 'take false', 'take true', 'take false'])
    })

    it('is sent before a toolbar key, once', async () => {
      const s = setup()
      await openNew(s)
      s.terminals.last.pending = 'echo hi'
      await s.user.click(screen.getByRole('button', { name: 'Enter' }))
      expect(inputs(s.conn)).toEqual(['echo hi', '\r'])
    })

    it('is sent before a Ctrl letter, and the letter is the only thing Ctrl touches', async () => {
      const s = setup()
      await openNew(s)
      s.terminals.last.pending = 'ca'
      await s.user.click(screen.getByRole('button', { name: 'Ctrl' }))
      await s.user.click(screen.getByRole('button', { name: 'Ctrl+C' }))
      expect(inputs(s.conn)).toEqual(['ca', '\u0003'])
    })

    it('is sent before pasted text', async () => {
      const s = setup()
      await openNew(s)
      s.terminals.last.pending = 'ab'
      await s.user.click(screen.getByRole('button', { name: 'Paste' }))
      await waitFor(() => expect(inputs(s.conn)).toEqual(['ab', 'pasted text']))
    })

    it('is not settled when a modifier is turned off', async () => {
      const s = setup()
      await openNew(s)
      vi.useFakeTimers({ toFake: ['Date'] })
      await s.user.click(screen.getByRole('button', { name: 'Ctrl' }))
      s.terminals.last.pending = 'ab'
      vi.advanceTimersByTime(500)
      await s.user.click(screen.getByRole('button', { name: 'Ctrl' }))
      vi.useRealTimers()
      expect(inputs(s.conn)).toEqual([])
      expect(s.terminals.last.calls).toEqual(['settle', 'take true', 'take false'])
    })
  })

  it('Alt and Shift turn on together with Ctrl, and the arrows carry them', async () => {
    const s = setup()
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Ctrl' }))
    await s.user.click(screen.getByRole('button', { name: 'Alt' }))
    await s.user.click(screen.getByRole('button', { name: 'Shift' }))
    expect(screen.getByRole('button', { name: 'Shift' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Paste' })).toBeInTheDocument()
    await s.user.click(screen.getByRole('button', { name: 'Left' }))
    expect(inputs(s.conn)).toEqual(['\u001b[1;8D'])
  })

  it('Alt then a typed key sends ESC before it, from the phone keyboard', async () => {
    const s = setup()
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Alt' }))
    act(() => s.terminals.last.type('b'))
    act(() => s.terminals.last.type('b'))
    expect(inputs(s.conn)).toEqual(['\u001bb', 'b'])
  })

  it('Shift then Tab sends back-tab', async () => {
    const s = setup()
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Shift' }))
    await s.user.click(screen.getByRole('button', { name: 'Tab' }))
    expect(inputs(s.conn)).toEqual(['\u001b[Z'])
  })

  it('a mouse report does not use up Ctrl', async () => {
    const s = setup()
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Ctrl' }))
    act(() => s.terminals.last.type('\u001b[<64;10;5M'))
    act(() => s.terminals.last.type('c'))
    expect(inputs(s.conn)).toEqual(['\u001b[<64;10;5M', '\u0003'])
  })

  it('a multi-character input with Ctrl on is sent unchanged and uses up Ctrl', async () => {
    const s = setup()
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Ctrl' }))
    act(() => s.terminals.last.type('ls -la'))
    expect(inputs(s.conn)).toEqual(['ls -la'])
    expect(screen.getByRole('button', { name: 'Ctrl' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('Ctrl then Enter still sends Enter', async () => {
    const s = setup()
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Ctrl' }))
    await s.user.click(screen.getByRole('button', { name: 'Enter' }))
    expect(inputs(s.conn)).toEqual(['\r'])
  })

  it('Enter after a swipe leaves copy mode first', async () => {
    const s = setup()
    await openNew(s)
    s.terminals.last.markScrolled()
    await s.user.click(screen.getByRole('button', { name: 'Enter' }))
    expect(inputs(s.conn)).toEqual([LEAVE_SCROLLBACK, '\r'])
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
    await s.user.click(screen.getByRole('button', { name: 'Alt' }))
    s.clipboard.readText.mockResolvedValueOnce('c')
    await s.user.click(screen.getByRole('button', { name: 'Paste' }))
    await waitFor(() => expect(inputs(s.conn)).toEqual(['c']))
    expect(ctrl).toHaveAttribute('aria-pressed', 'true')
    act(() => s.terminals.last.type('c'))
    expect(inputs(s.conn)).toEqual(['c', '\u001b\u0003'])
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
    const clipboard = { readText: async () => '', writeText: async () => {} }
    const view = render(
      <TerminalTab
        conn={conn}
        createTerminal={terminals.create}
        viewport={viewport}
        clipboard={clipboard}
        commands={NO_COMMANDS}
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
        commands={NO_COMMANDS}
        visible
      />,
    )
    expect(terminals.last.fits).toBeGreaterThan(fitsHidden)
    expect(viewport.listeners.size).toBe(1)
  })

  it('fits again when its own box changes size, and stops watching when it goes', async () => {
    const watchers: { callback: () => void; disconnect: ReturnType<typeof vi.fn> }[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        disconnect = vi.fn()
        constructor(callback: () => void) {
          watchers.push({ callback, disconnect: this.disconnect })
        }
        observe() {}
      },
    )
    const s = setup()
    await openNew(s)
    const fits = s.terminals.last.fits
    act(() => watchers.at(-1)?.callback())
    expect(s.terminals.last.fits).toBeGreaterThan(fits)
    s.view.unmount()
    expect(watchers.at(-1)?.disconnect).toHaveBeenCalled()
    vi.unstubAllGlobals()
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

describe('TerminalTab on other systems', () => {
  const linux: SystemInfo = { os: 'linux', power: [], shells: ['zsh'] }

  it('offers both shells when the laptop has not said what it runs on', () => {
    setup()
    expect(screen.getByRole('button', { name: 'New zsh' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New PowerShell' })).toBeInTheDocument()
  })

  it('offers both shells on Windows and keeps the name zsh', () => {
    setup({ system: { os: 'wsl', power: [], shells: ['zsh', 'powershell'] } })
    expect(screen.getByRole('button', { name: 'New zsh' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New PowerShell' })).toBeInTheDocument()
  })

  it('shows no PowerShell button on Linux and calls the shell a shell', async () => {
    const s = setup({ system: linux, terms: [{ id: ID, shell: 'zsh' }] })
    expect(screen.queryByRole('button', { name: 'New PowerShell' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'New zsh' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Open shell 1' })).toBeInTheDocument()
    await s.user.click(screen.getByRole('button', { name: 'New shell' }))
    expect(s.conn.last.message).toMatchObject({ t: 'term.open', shell: 'zsh' })
  })

  it('says so when the laptop has no shell the app can start', () => {
    setup({ system: { os: 'linux', power: [], shells: [] } })
    expect(screen.queryByRole('button', { name: /^New/ })).toBeNull()
    expect(screen.getByText('This laptop has no shell the app can start.')).toBeInTheDocument()
  })
})

describe('taking text out of the terminal', () => {
  const CODE = 'eyJ2IjoxLCJpZCI6IjAxOTRhZGE5LWQxYjctN2YzZC1hNmM1LWY4ZGE0M2I4YzJlMSJ9'

  it('copies the selection when there is one', async () => {
    const s = setup()
    await openNew(s)
    s.terminals.last.selected = CODE
    await s.user.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(s.clipboard.writeText).toHaveBeenCalledWith(CODE))
    expect(screen.getByText(`Copied ${CODE.length} characters.`)).toBeInTheDocument()
    expect(s.terminals.last.cleared).toBe(1)
  })

  it('copies the rows on screen when nothing is selected, so a long line comes off in one tap', async () => {
    const s = setup()
    await openNew(s)
    s.terminals.last.screenText = `paste this code into the app: ${CODE}`
    await s.user.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() =>
      expect(s.clipboard.writeText).toHaveBeenCalledWith(`paste this code into the app: ${CODE}`),
    )
  })

  it('turns finger selection on and off, and leaves it after a copy', async () => {
    const s = setup()
    await openNew(s)
    const select = screen.getByRole('button', { name: 'Select' })
    expect(select).toHaveAttribute('aria-pressed', 'false')
    await s.user.click(select)
    expect(select).toHaveAttribute('aria-pressed', 'true')
    expect(s.terminals.last.selecting).toBe(true)
    expect(screen.getByText('Drag over the text to select it, then tap Copy.')).toBeInTheDocument()
    s.terminals.last.selected = CODE
    await s.user.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(s.terminals.last.selecting).toBe(false))
    expect(select).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByText('Drag over the text to select it, then tap Copy.')).toBeNull()
  })

  it('says so when the clipboard refuses', async () => {
    const s = setup()
    await openNew(s)
    s.terminals.last.screenText = 'text'
    s.clipboard.writeText.mockRejectedValueOnce(new Error('no clipboard'))
    await s.user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not copy. Allow clipboard access and try again.',
    )
  })

  it('shows the copied note for three seconds', async () => {
    const s = setup()
    await openNew(s)
    vi.useFakeTimers()
    s.terminals.last.screenText = 'text'
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Copy' })))
    expect(screen.getByText('Copied 4 characters.')).toBeInTheDocument()
    act(() => void vi.advanceTimersByTime(2999))
    expect(screen.getByText('Copied 4 characters.')).toBeInTheDocument()
    act(() => void vi.advanceTimersByTime(1))
    expect(screen.queryByText('Copied 4 characters.')).toBeNull()
    vi.useRealTimers()
  })

  it('says there is nothing to copy yet', async () => {
    const s = setup()
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('There is nothing to copy yet.')
    expect(s.clipboard.writeText).not.toHaveBeenCalled()
  })
})

describe('the text of the terminal', () => {
  const LONG = `start-${'0123456789'.repeat(40)}-end`
  const TEXT = `first line\n${LONG}\n$ `

  async function openText(s: ReturnType<typeof setup>, text = TEXT) {
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Text' }))
    expect(s.conn.last.message).toEqual({ t: 'term.read', re: 'r2', id: ID })
    await act(async () => s.conn.last.resolve({ t: 'term.text', re: 'r2', text }))
  }

  it('offers no Text button until the laptop said it can read the text', async () => {
    const s = setup()
    await openNew(s)
    expect(screen.queryByRole('button', { name: 'Text' })).toBeNull()
    act(() => s.conn.set({ features: ['term.text'] }))
    expect(screen.getByRole('button', { name: 'Text' })).toBeInTheDocument()
  })

  it('offers it only once the terminal has an id, and not after the session ended', async () => {
    const s = setup({ termText: true })
    await s.user.click(screen.getByRole('button', { name: 'New zsh' }))
    expect(screen.queryByRole('button', { name: 'Text' })).toBeNull()
    await act(async () => s.conn.last.resolve({ t: 'term.opened', re: 'r1', id: ID }))
    expect(screen.getByRole('button', { name: 'Text' })).toBeInTheDocument()
    act(() => s.conn.emit({ t: 'term.exit', id: ID }))
    expect(screen.queryByRole('button', { name: 'Text' })).toBeNull()
  })

  it('shows the whole text as plain page text, with a long line unbroken', async () => {
    const s = setup({ termText: true })
    await openText(s)
    const box = screen.getByLabelText('Terminal text')
    expect(box.querySelector('pre')?.textContent).toBe(TEXT)
    expect(box.textContent).toBe(TEXT)
    expect(box.textContent).toContain(LONG)
    expect(screen.getByRole('button', { name: 'Copy all' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Select' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull()
    expect(screen.queryByRole('toolbar', { name: 'Terminal keys' })).toBeNull()
  })

  it('shows a busy label while it loads, and scrolls to the bottom when it opens', async () => {
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900)
    const s = setup({ termText: true })
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Text' }))
    expect(screen.getByRole('button', { name: 'Loading text' })).toBeDisabled()
    await act(async () => s.conn.last.resolve({ t: 'term.text', re: 'r2', text: TEXT }))
    expect(screen.getByLabelText('Terminal text').scrollTop).toBe(900)
    scrollHeight.mockRestore()
  })

  it('says when the terminal has no text yet, and copies nothing', async () => {
    const s = setup({ termText: true })
    await openText(s, '')
    expect(screen.getByLabelText('Terminal text')).toHaveTextContent(
      'There is no text in this terminal yet.',
    )
    await s.user.click(screen.getByRole('button', { name: 'Copy all' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('There is nothing to copy yet.')
    expect(s.clipboard.writeText).not.toHaveBeenCalled()
  })

  it('copies all of it and says how much', async () => {
    const s = setup({ termText: true })
    await openText(s)
    await s.user.click(screen.getByRole('button', { name: 'Copy all' }))
    await waitFor(() => expect(s.clipboard.writeText).toHaveBeenCalledWith(TEXT))
    expect(await screen.findByText(`Copied ${TEXT.length} characters.`)).toBeInTheDocument()
  })

  it('says so when the clipboard refuses, then copies on the next try', async () => {
    const s = setup({ termText: true })
    await openText(s)
    s.clipboard.writeText.mockRejectedValueOnce(new Error('no clipboard'))
    await s.user.click(screen.getByRole('button', { name: 'Copy all' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not copy.')
    await s.user.click(screen.getByRole('button', { name: 'Copy all' }))
    expect(await screen.findByText(`Copied ${TEXT.length} characters.`)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('goes back to the live terminal and forgets the text', async () => {
    const s = setup({ termText: true })
    await openText(s)
    const fits = s.terminals.last.fits
    await s.user.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.queryByLabelText('Terminal text')).toBeNull()
    expect(screen.queryByText(/first line/)).toBeNull()
    expect(screen.getByRole('toolbar', { name: 'Terminal keys' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Select' })).toBeInTheDocument()
    expect(s.terminals.last.fits).toBeGreaterThan(fits)
    await s.user.click(screen.getByRole('button', { name: 'Text' }))
    expect(screen.queryByText(/first line/)).toBeNull()
  })

  it('does not refit the hidden terminal while the text shows', async () => {
    const s = setup({ termText: true })
    await openText(s)
    const fits = s.terminals.last.fits
    s.viewport.change(300)
    expect(s.terminals.last.fits).toBe(fits)
  })

  it.each([
    ['the phone locks', (s: ReturnType<typeof setup>) => s.conn.set({ status: 'locked' })],
    ['the connection drops', (s: ReturnType<typeof setup>) => s.conn.set({ status: 'connecting' })],
  ])('drops the text when %s', async (_name, change) => {
    const s = setup({ termText: true })
    await openText(s)
    act(() => change(s))
    expect(screen.queryByText(/first line/)).toBeNull()
    expect(screen.queryByLabelText('Terminal text')).toBeNull()
  })

  it('drops the text on leaving the tab, and does not bring it back', async () => {
    const s = setup({ termText: true })
    await openText(s)
    s.view.rerender(
      <TerminalTab
        conn={s.conn}
        createTerminal={s.terminals.create}
        viewport={s.viewport}
        clipboard={s.clipboard}
        commands={NO_COMMANDS}
        visible={false}
      />,
    )
    expect(screen.queryByText(/first line/)).toBeNull()
    expect(document.body.textContent).not.toContain('first line')
  })

  it.each([
    ['the phone locks', (s: ReturnType<typeof setup>) => s.conn.set({ status: 'locked' })],
    ['the connection drops', (s: ReturnType<typeof setup>) => s.conn.set({ status: 'connecting' })],
    [
      'the tab is left',
      (s: ReturnType<typeof setup>) =>
        s.view.rerender(
          <TerminalTab
            conn={s.conn}
            createTerminal={s.terminals.create}
            viewport={s.viewport}
            clipboard={s.clipboard}
            commands={NO_COMMANDS}
            visible={false}
          />,
        ),
    ],
  ])('ignores a reply that arrives after %s', async (_name, change) => {
    const s = setup({ termText: true })
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Text' }))
    const waiting = s.conn.last
    act(() => change(s))
    await act(async () => waiting.resolve({ t: 'term.text', re: 'r2', text: TEXT }))
    expect(document.body.textContent).not.toContain('first line')
    expect(screen.queryByLabelText('Terminal text')).toBeNull()
  })

  it('ignores an error that arrives after the phone locked', async () => {
    const s = setup({ termText: true })
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Text' }))
    const waiting = s.conn.last
    act(() => s.conn.set({ status: 'locked' }))
    await act(async () => waiting.reject(new RequestError('too_large', 'The line is too big.')))
    expect(screen.queryByText('The line is too big.')).toBeNull()
  })

  it('shows the laptop error and stays on the terminal', async () => {
    const s = setup({ termText: true })
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Text' }))
    await act(async () => s.conn.last.reject(new RequestError('too_large', 'The line is too big.')))
    expect(await screen.findByRole('alert')).toHaveTextContent('The line is too big.')
    expect(screen.getByRole('button', { name: 'Text' })).toBeEnabled()
    expect(screen.queryByLabelText('Terminal text')).toBeNull()
  })

  it('treats a reply of the wrong kind as an error', async () => {
    const s = setup({ termText: true })
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Text' }))
    await act(async () => s.conn.last.resolve({ t: 'ok', re: 'r2' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')
  })
})

describe('tapping a line to copy it', () => {
  const LINE = `echo ${'0123456789'.repeat(30)}`

  async function selecting(options: { termText?: boolean } = { termText: true }) {
    const s = setup(options)
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Select' }))
    return s
  }

  it('asks the laptop for the whole line of the tapped row and copies it', async () => {
    const s = await selecting()
    expect(
      screen.getByText('Tap a line to copy it, or drag over text to select it, then tap Copy.'),
    ).toBeInTheDocument()
    act(() => s.terminals.last.tap(4))
    expect(s.conn.last.message).toEqual({ t: 'term.line', re: 'r2', id: ID, row: 4 })
    await act(async () => s.conn.last.resolve({ t: 'term.text', re: 'r2', text: LINE }))
    await waitFor(() => expect(s.clipboard.writeText).toHaveBeenCalledWith(LINE))
    expect(await screen.findByText(`Copied ${LINE.length} characters.`)).toBeInTheDocument()
    expect(s.terminals.last.cleared).toBe(1)
    expect(s.terminals.last.selecting).toBe(false)
    expect(screen.getByRole('button', { name: 'Select' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('copies the row as drawn when the laptop cannot give the line', async () => {
    const s = await selecting()
    s.terminals.last.rowTexts = ['', '', 'drawn row']
    act(() => s.terminals.last.tap(2))
    await act(async () =>
      s.conn.last.reject(new RequestError('unsupported', 'a full-screen program is showing')),
    )
    await waitFor(() => expect(s.clipboard.writeText).toHaveBeenCalledWith('drawn row'))
  })

  it('copies the row as drawn when the reply is of the wrong kind', async () => {
    const s = await selecting()
    s.terminals.last.rowTexts = ['drawn row']
    act(() => s.terminals.last.tap(0))
    await act(async () => s.conn.last.resolve({ t: 'ok', re: 'r2' }))
    await waitFor(() => expect(s.clipboard.writeText).toHaveBeenCalledWith('drawn row'))
  })

  it('says a blank line is empty, and copies nothing', async () => {
    const s = await selecting()
    act(() => s.terminals.last.tap(1))
    await act(async () => s.conn.last.resolve({ t: 'term.text', re: 'r2', text: '' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('That line is empty.')
    expect(s.clipboard.writeText).not.toHaveBeenCalled()
  })

  it('says so when the clipboard refuses', async () => {
    const s = await selecting()
    s.clipboard.writeText.mockRejectedValueOnce(new Error('no clipboard'))
    act(() => s.terminals.last.tap(1))
    await act(async () => s.conn.last.resolve({ t: 'term.text', re: 'r2', text: LINE }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not copy.')
  })

  it('sends nothing when the laptop did not say it can', async () => {
    const s = await selecting({ termText: false })
    expect(screen.getByText('Drag over the text to select it, then tap Copy.')).toBeInTheDocument()
    act(() => s.terminals.last.tap(3))
    expect(s.conn.waiting).toHaveLength(1)
    expect(s.clipboard.writeText).not.toHaveBeenCalled()
  })

  it('sends nothing before the terminal has an id', async () => {
    const s = setup({ termText: true })
    await s.user.click(screen.getByRole('button', { name: 'New zsh' }))
    await s.user.click(screen.getByRole('button', { name: 'Select' }))
    act(() => s.terminals.last.tap(3))
    expect(s.conn.waiting).toHaveLength(1)
  })

  it('says the line is empty when the terminal went before the laptop answered', async () => {
    const s = await selecting()
    const terminal = s.terminals.last
    const waiting = s.conn.waiting.length
    act(() => terminal.tap(1))
    const reply = s.conn.waiting[waiting]
    s.view.unmount()
    await act(async () => reply?.reject(new RequestError('failed', 'gone')))
    expect(s.clipboard.writeText).not.toHaveBeenCalled()
  })

  it('stops listening for taps when the terminal goes', async () => {
    const s = await selecting()
    const terminal = s.terminals.last
    s.view.unmount()
    expect(terminal.tapListeners.size).toBe(0)
  })

  it('leaves the drag selection and the Copy button as they were', async () => {
    const s = await selecting()
    s.terminals.last.selected = LINE.slice(0, 10)
    await s.user.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(s.clipboard.writeText).toHaveBeenCalledWith(LINE.slice(0, 10)))
    expect(s.conn.waiting).toHaveLength(1)
  })
})

describe('saved commands', () => {
  const saved: SavedCommand[] = [
    { id: 'a', text: 'git status', enter: true },
    { id: 'b', text: 'npm test', enter: false },
  ]

  async function openList(s: ReturnType<typeof setup>) {
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Commands' }))
    await screen.findByRole('dialog', { name: 'Commands' })
  }

  it('has no Commands button until a terminal is open', () => {
    setup({ saved })
    expect(screen.queryByRole('button', { name: 'Commands' })).toBeNull()
  })

  it('pastes a saved command into the terminal and presses Enter when asked', async () => {
    const s = setup({ saved })
    await openList(s)
    await s.user.click(screen.getByRole('button', { name: 'Type git status' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(s.terminals.last.pasted).toEqual(['git status'])
    expect(inputs(s.conn)).toEqual(['git status', '\r'])
    expect(s.terminals.last.calls).toContain('settle')
  })

  it('types a command without Enter when that option is off', async () => {
    const s = setup({ saved })
    await openList(s)
    await s.user.click(screen.getByRole('button', { name: 'Type npm test' }))
    expect(inputs(s.conn)).toEqual(['npm test'])
  })

  it('does not let a held Ctrl change the pasted text', async () => {
    const s = setup({ saved })
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Ctrl' }))
    await s.user.click(screen.getByRole('button', { name: 'Commands' }))
    await s.user.click(await screen.findByRole('button', { name: 'Type npm test' }))
    expect(inputs(s.conn)).toEqual(['npm test'])
    expect(screen.getByRole('button', { name: 'Ctrl' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('tells a laptop that lists term.typed how long the command was, never what it was', async () => {
    const s = setup({ saved, typed: true })
    await openList(s)
    await s.user.click(screen.getByRole('button', { name: 'Type git status' }))
    expect(s.conn.sent.at(-1)).toEqual({ t: 'term.typed', id: ID, length: 10 })
  })

  it('does not send term.typed to a laptop that does not list it', async () => {
    const s = setup({ saved })
    await openList(s)
    await s.user.click(screen.getByRole('button', { name: 'Type git status' }))
    expect(s.conn.sent.some((m) => m.t === 'term.typed')).toBe(false)
  })

  it('does nothing when the session ended before the tap', async () => {
    const s = setup({ saved })
    await openList(s)
    act(() => s.conn.emit({ t: 'term.exit', id: ID }))
    await s.user.click(screen.getByRole('button', { name: 'Type git status' }))
    expect(inputs(s.conn)).toEqual([])
  })

  it('saves added, edited and removed commands to the store', async () => {
    const s = setup({ saved })
    await openList(s)
    await s.user.click(screen.getByRole('button', { name: 'Add a command' }))
    await s.user.type(screen.getByLabelText('Command'), 'htop')
    await s.user.click(screen.getByRole('button', { name: 'Save' }))
    expect(s.commands.save.mock.lastCall?.[0].map((c) => c.text)).toEqual([
      'git status',
      'npm test',
      'htop',
    ])
  })

  it('says when the commands cannot be read or saved', async () => {
    const s = setup({ saved })
    s.commands.load.mockRejectedValueOnce(new Error('denied'))
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Commands' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not read')
    s.commands.save.mockRejectedValueOnce(new Error('full'))
    await s.user.click(screen.getByRole('button', { name: 'Add a command' }))
    await s.user.type(screen.getByLabelText('Command'), 'x')
    await s.user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save')
    await s.user.click(screen.getByRole('button', { name: 'Add a command' }))
    await s.user.type(screen.getByLabelText('Command'), 'y')
    await s.user.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('closes the list without typing anything', async () => {
    const s = setup({ saved })
    await openList(s)
    await s.user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(inputs(s.conn)).toEqual([])
  })
})

describe('TerminalTab opened from a notification', () => {
  function withOpen(openId: string | undefined, terms: { id: string; shell: 'zsh' }[]) {
    const conn = new FakeConnection()
    conn.snapshot = { ...conn.snapshot, terms }
    const onOpened = vi.fn()
    render(
      <TerminalTab
        conn={conn}
        createTerminal={fakeTerminals().create}
        viewport={new FakeViewport()}
        clipboard={{ readText: async () => '', writeText: async () => {} }}
        commands={{ load: async () => [], save: async () => {} }}
        visible
        openId={openId}
        onOpened={onOpened}
      />,
    )
    return { conn, onOpened }
  }

  it('attaches to the terminal and says it is done', () => {
    const { conn, onOpened } = withOpen(ID, [{ id: ID, shell: 'zsh' }])
    expect(conn.last.message).toMatchObject({ t: 'term.attach', id: ID })
    expect(onOpened).toHaveBeenCalledOnce()
  })

  it('only says it is done when that terminal is gone', () => {
    const { conn, onOpened } = withOpen(OTHER, [{ id: ID, shell: 'zsh' }])
    expect(conn.waiting).toHaveLength(0)
    expect(onOpened).toHaveBeenCalledOnce()
  })

  it('does nothing without a terminal to open', () => {
    const { onOpened } = withOpen(undefined, [{ id: ID, shell: 'zsh' }])
    expect(onOpened).not.toHaveBeenCalled()
  })
})

describe('sticky modifiers', () => {
  afterEach(() => vi.useRealTimers())

  it('one tap lights a key for the next key only', async () => {
    const s = setup()
    await openNew(s)
    const alt = screen.getByRole('button', { name: 'Alt' })
    await s.user.click(alt)
    expect(alt).toHaveAttribute('data-hold', 'once')
    expect(alt).toHaveAttribute('aria-pressed', 'true')
    await s.user.click(screen.getByRole('button', { name: 'Up' }))
    expect(inputs(s.conn)).toEqual(['\u001b[1;3A'])
    expect(alt).toHaveAttribute('data-hold', 'off')
  })

  it('two quick taps lock it, and one more turns it off', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const s = setup()
    await openNew(s)
    const ctrl = () => screen.getByRole('button', { name: /^Ctrl( locked)?$/ })
    await s.user.click(ctrl())
    vi.advanceTimersByTime(100)
    await s.user.click(ctrl())
    expect(ctrl()).toHaveAttribute('data-hold', 'locked')
    expect(ctrl()).toHaveAccessibleName('Ctrl locked')
    expect(ctrl()).toHaveTextContent('🔒')
    act(() => s.terminals.last.type('c'))
    act(() => s.terminals.last.type('c'))
    expect(inputs(s.conn)).toEqual(['\u0003', '\u0003'])
    expect(ctrl()).toHaveAttribute('data-hold', 'locked')
    await s.user.click(screen.getByRole('button', { name: 'Ctrl+C' }))
    expect(inputs(s.conn).at(-1)).toBe('\u0003')
    expect(ctrl()).toHaveAttribute('data-hold', 'locked')
    await s.user.click(ctrl())
    expect(ctrl()).toHaveAttribute('data-hold', 'off')
    expect(ctrl()).not.toHaveTextContent('🔒')
    act(() => s.terminals.last.type('c'))
    expect(inputs(s.conn).at(-1)).toBe('c')
  })

  it('a locked Alt goes on every row key', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const s = setup()
    await openNew(s)
    const alt = screen.getByRole('button', { name: 'Alt' })
    await s.user.click(alt)
    await s.user.click(screen.getByRole('button', { name: 'Alt' }))
    await s.user.click(screen.getByRole('button', { name: 'Left' }))
    await s.user.click(screen.getByRole('button', { name: 'Right' }))
    expect(inputs(s.conn)).toEqual(['\u001b[1;3D', '\u001b[1;3C'])
  })

  it('keeps a locked Ctrl when a command is typed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const s = setup({ saved: [{ id: '1', text: 'ls', enter: false }] })
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'Ctrl' }))
    await s.user.click(screen.getByRole('button', { name: 'Ctrl' }))
    await s.user.click(screen.getByRole('button', { name: 'Commands' }))
    await s.user.click(await screen.findByRole('button', { name: 'Type ls' }))
    expect(screen.getByRole('button', { name: 'Ctrl locked' })).toBeInTheDocument()
  })
})

describe('the more menu', () => {
  it('holds Close this terminal at the end of the row, out of the way', async () => {
    const s = setup()
    await openNew(s)
    expect(screen.queryByRole('button', { name: 'Close this terminal' })).toBeNull()
    expect(screen.queryByRole('menuitem')).toBeNull()
    const more = screen.getByRole('button', { name: 'More' })
    expect(more.parentElement?.parentElement?.lastElementChild).toBe(more.parentElement)
    await s.user.click(more)
    expect(more).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('menuitem', { name: 'Close this terminal' })).toBeInTheDocument()
    await s.user.click(more)
    expect(screen.queryByRole('menuitem')).toBeNull()
  })

  it('closes on a tap elsewhere, but not on a tap inside it', async () => {
    const s = setup()
    await openNew(s)
    await s.user.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.pointerDown(screen.getByRole('menu'))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.pointerDown(document)
    expect(screen.queryByRole('menu')).toBeNull()
    await s.user.click(screen.getByRole('button', { name: 'More' }))
    await s.user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('is not there once the session ended', async () => {
    const s = setup()
    await openNew(s)
    act(() => s.conn.emit({ t: 'term.exit', id: ID }))
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull()
  })
})

describe('flicks and pinches on the terminal', () => {
  afterEach(() => {
    vi.useRealTimers()
    localStorage.clear()
  })

  it('a flick sends one arrow key, and Ctrl on holds for it', async () => {
    const s = setup()
    await openNew(s)
    act(() => s.terminals.last.flick('up'))
    act(() => s.terminals.last.flick('left'))
    expect(inputs(s.conn)).toEqual(['\u001b[A', '\u001b[D'])
    await s.user.click(screen.getByRole('button', { name: 'Ctrl' }))
    act(() => s.terminals.last.flick('right'))
    expect(inputs(s.conn).at(-1)).toBe('\u001b[1;5C')
  })

  it('a flick after the terminal closed goes nowhere', async () => {
    const s = setup()
    await openNew(s)
    const terminal = s.terminals.last
    s.view.unmount()
    act(() => terminal.flick('up'))
    expect(inputs(s.conn)).toEqual([])
  })

  it('starts at the size kept for this laptop', async () => {
    localStorage.setItem('copy-pasta:termfont:laptop-1', '18')
    const s = setup({ laptopId: 'laptop-1' })
    await openNew(s)
    expect(s.terminals.last.font).toBe(18)
  })

  it('a pinch is kept for this laptop and tells tmux the new size', async () => {
    const s = setup({ laptopId: 'laptop-1' })
    await openNew(s)
    const terminal = s.terminals.last
    const fits = terminal.fits
    terminal.size = { cols: 60, rows: 20 }
    act(() => terminal.pinch(17))
    expect(localStorage.getItem('copy-pasta:termfont:laptop-1')).toBe('17')
    expect(terminal.fits).toBe(fits + 1)
    expect(s.conn.sent.at(-1)).toEqual({ t: 'term.resize', id: ID, cols: 60, rows: 20 })
  })

  it('a pinch with no laptop is not kept', async () => {
    const s = setup()
    await openNew(s)
    act(() => s.terminals.last.pinch(17))
    expect(localStorage.length).toBe(0)
  })
})
