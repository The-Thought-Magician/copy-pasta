import type { AgentMessage } from '@copy-pasta/protocol'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { ConnectionLostError, RequestError } from '../net/connection.ts'
import { ClipboardHistory } from './ClipboardHistory.tsx'

const GUID = '{0A1B2C3D-4E5F-6789-ABCD-EF0123456789}'
const GUID2 = '{11111111-2222-3333-4444-555555555555}'
const GUID3 = '{22222222-3333-4444-5555-666666666666}'
const AT = new Date(2026, 4, 17, 14, 5).getTime()
const at = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

type List = Extract<AgentMessage, { t: 'clip.list' }>
const items: List['items'] = [
  { id: GUID, kind: 'text', at: AT, preview: 'first line\nsecond line', cut: false },
  { id: GUID2, kind: 'image', at: AT - 60_000, preview: '', cut: false },
  { id: GUID3, kind: 'other', at: AT - 120_000, preview: '', cut: false },
]
const list = (re: string, change: Partial<List> = {}): List => ({
  t: 'clip.list',
  re,
  state: 'available',
  items,
  ...change,
})

function setup(visible = true) {
  const onGet = vi.fn()
  const conn = new FakeConnection()
  const clipboard = { writeText: vi.fn(async () => {}) }
  const view = render(
    <ClipboardHistory conn={conn} clipboard={clipboard} visible={visible} onGet={onGet} />,
  )
  const again = (next: boolean) =>
    view.rerender(
      <ClipboardHistory conn={conn} clipboard={clipboard} visible={next} onGet={onGet} />,
    )
  return { conn, clipboard, again, onGet, user: userEvent.setup() }
}

async function shown() {
  const ctx = setup()
  await ctx.user.click(screen.getByRole('button', { name: 'Show history' }))
  await act(async () => ctx.conn.last.resolve(list('r1')))
  return ctx
}

describe('loading', () => {
  it('asks only when the button is tapped', () => {
    const { conn } = setup()
    expect(conn.waiting).toEqual([])
    expect(screen.getByRole('button', { name: 'Show history' })).toBeEnabled()
  })

  it('shows loading and blocks a second tap while waiting', async () => {
    const { conn, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Show history' }))
    expect(conn.last.message).toEqual({ t: 'clip.history', re: 'r1' })
    expect(screen.getByRole('button', { name: 'Loading history' })).toBeDisabled()
    await act(async () => conn.last.resolve(list('r1')))
    expect(screen.queryByRole('button', { name: 'Loading history' })).toBeNull()
  })

  it('lists the items newest first with a visible preview, a time and a label for the rest', async () => {
    await shown()
    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent(`${at(AT)}first line second line`)
    expect(within(rows[0] as HTMLElement).getByRole('button')).toBeInTheDocument()
    expect(rows[1]).toHaveTextContent(`${at(AT - 60_000)}Image`)
    expect(rows[2]).toHaveTextContent(`${at(AT - 120_000)}Not text`)
    expect(within(rows[1] as HTMLElement).queryByRole('button')).toBeNull()
    expect(within(rows[2] as HTMLElement).queryByRole('button')).toBeNull()
  })

  it('marks a cut preview with an ellipsis', async () => {
    const { user, conn } = setup()
    await user.click(screen.getByRole('button', { name: 'Show history' }))
    const long = { ...items[0], cut: true } as List['items'][number]
    await act(async () => conn.last.resolve(list('r1', { items: [long] })))
    expect(screen.getByRole('button', { name: /second line…$/ })).toBeInTheDocument()
  })

  it('says when the history is empty', async () => {
    const { user, conn, onGet } = setup()
    await user.click(screen.getByRole('button', { name: 'Show history' }))
    await act(async () => conn.last.resolve(list('r1', { items: [] })))
    expect(screen.getByText('No history yet.')).toBeInTheDocument()
    expect(screen.getByText('Text you copy on the laptop shows here.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Get from laptop' }))
    expect(onGet).toHaveBeenCalledOnce()
    expect(screen.queryByRole('listitem')).toBeNull()
  })

  it('says when history is turned off in Windows', async () => {
    const { user, conn } = setup()
    await user.click(screen.getByRole('button', { name: 'Show history' }))
    await act(async () => conn.last.resolve(list('r1', { state: 'off', items: [] })))
    expect(
      screen.getByText(
        'Clipboard history is off in Windows. Turn it on in Settings, System, Clipboard.',
      ),
    ).toBeInTheDocument()
  })

  it('says when the laptop has no history', async () => {
    const { user, conn } = setup()
    await user.click(screen.getByRole('button', { name: 'Show history' }))
    await act(async () => conn.last.resolve(list('r1', { state: 'unsupported', items: [] })))
    expect(screen.getByText('This laptop has no clipboard history.')).toBeInTheDocument()
    expect(screen.getByText('Update copy-pasta on the laptop.')).toBeInTheDocument()
  })

  it('shows a request error and lets the owner try again', async () => {
    const { user, conn } = setup()
    await user.click(screen.getByRole('button', { name: 'Show history' }))
    await act(async () => conn.last.reject(new RequestError('clipboard', 'could not read it')))
    expect(await screen.findByRole('alert')).toHaveTextContent('could not read it')
    expect(screen.getByRole('button', { name: 'Show history' })).toBeEnabled()
  })

  it('says when the laptop is not connected', async () => {
    const { user, conn } = setup()
    await user.click(screen.getByRole('button', { name: 'Show history' }))
    await act(async () => conn.last.reject(new ConnectionLostError()))
    expect(await screen.findByRole('alert')).toHaveTextContent('The laptop is not connected')
  })

  it('treats an unexpected reply as an error', async () => {
    const { user, conn } = setup()
    await user.click(screen.getByRole('button', { name: 'Show history' }))
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')
  })
})

describe('refresh and hide', () => {
  it('refreshes in place and shows the new items', async () => {
    const { conn, user } = await shown()
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(conn.last.message).toEqual({ t: 'clip.history', re: 'r2' })
    expect(screen.getByRole('button', { name: 'Loading history' })).toBeDisabled()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    await act(async () => conn.last.resolve(list('r2', { items: [items[0] as List['items'][0]] })))
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
  })

  it('keeps the old list when a refresh fails', async () => {
    const { conn, user } = await shown()
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    await act(async () => conn.last.reject(new ConnectionLostError()))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
  })

  it('drops the list and the notice on Hide', async () => {
    const { user } = await shown()
    await user.click(screen.getByRole('button', { name: 'Hide history' }))
    expect(screen.queryByRole('listitem')).toBeNull()
    expect(screen.queryByText(/first line/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Show history' })).toBeEnabled()
  })

  it('ignores an answer that arrives after Hide', async () => {
    const { conn, user } = await shown()
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    await user.click(screen.getByRole('button', { name: 'Hide history' }))
    await act(async () => conn.last.resolve(list('r2')))
    expect(screen.queryByRole('listitem')).toBeNull()
    expect(screen.getByRole('button', { name: 'Show history' })).toBeEnabled()
  })
})

describe('opening an item', () => {
  async function opened() {
    const ctx = await shown()
    await ctx.user.click(screen.getByRole('button', { name: /first line/ }))
    return ctx
  }

  it('asks for the item and shows its whole text with line breaks', async () => {
    const { conn } = await opened()
    expect(conn.last.message).toEqual({ t: 'clip.item', re: 'r2', id: GUID })
    await act(async () => conn.last.resolve({ t: 'clip.text', re: 'r2', text: 'a\r\nb 🎉\n\nc' }))
    expect(document.querySelector('.history-text')?.textContent).toBe('a\r\nb 🎉\n\nc')
    expect(screen.queryByRole('listitem')).toBeNull()
  })

  it('blocks other taps while it waits', async () => {
    await opened()
    expect(screen.getByRole('button', { name: /first line/ })).toBeDisabled()
  })

  it('copies the whole text', async () => {
    const { conn, clipboard, user } = await opened()
    await act(async () => conn.last.resolve({ t: 'clip.text', re: 'r2', text: 'whole text' }))
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(clipboard.writeText).toHaveBeenCalledWith('whole text')
    expect(await screen.findByRole('status')).toHaveTextContent('Copied.')
  })

  it('says when copying is not allowed', async () => {
    const { conn, clipboard, user } = await opened()
    clipboard.writeText.mockRejectedValueOnce(new Error('denied'))
    await act(async () => conn.last.resolve({ t: 'clip.text', re: 'r2', text: 'whole text' }))
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not copy. Select the text and copy it by hand.',
    )
  })

  it('goes back to the list and keeps it', async () => {
    const { conn, user } = await opened()
    await act(async () => conn.last.resolve({ t: 'clip.text', re: 'r2', text: 'whole text' }))
    await user.click(screen.getByRole('button', { name: 'Back to list' }))
    expect(screen.queryByText('whole text')).toBeNull()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
  })

  it('shows the error when the item is gone and stays on the list', async () => {
    const { conn } = await opened()
    await act(async () =>
      conn.last.reject(new RequestError('gone', 'that item is no longer in the history')),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer in the history')
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
  })
})

describe('privacy', () => {
  it.each([
    ['the list', false],
    ['an open item', true],
  ])('drops %s when the tab is left, locked or disconnected', async (_name, open) => {
    const { conn, again, user } = await shown()
    if (open) {
      await user.click(screen.getByRole('button', { name: /first line/ }))
      await act(async () => conn.last.resolve({ t: 'clip.text', re: 'r2', text: 'private words' }))
    }
    again(false)
    expect(screen.queryByText(/first line|private words/)).toBeNull()
    expect(document.querySelector('.history-text')).toBeNull()
    again(true)
    expect(screen.queryByText(/first line|private words/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Show history' })).toBeEnabled()
  })

  it('ignores a list that arrives after the tab was left', async () => {
    const { conn, again, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Show history' }))
    again(false)
    await act(async () => conn.last.resolve(list('r1')))
    again(true)
    expect(screen.queryByRole('listitem')).toBeNull()
    expect(screen.getByRole('button', { name: 'Show history' })).toBeEnabled()
  })

  it('ignores an error that arrives after the tab was left', async () => {
    const { conn, again, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Show history' }))
    again(false)
    await act(async () => conn.last.reject(new ConnectionLostError()))
    again(true)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('asks nothing while it is not shown', () => {
    const { conn } = setup(false)
    expect(conn.waiting).toEqual([])
    expect(conn.sent).toEqual([])
  })
})
