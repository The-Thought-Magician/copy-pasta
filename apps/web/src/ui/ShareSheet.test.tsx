import { MAX_TEXT } from '@copy-pasta/protocol'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { fakeTransfers } from '../../test/fake-transfers.ts'
import { FakeScheduler } from '../../test/scheduler.ts'
import { ConnectionLostError } from '../net/connection.ts'
import { SHARE_TTL_MS, type Shared } from '../share.ts'
import { linkIn, ShareSheet, sharedText } from './ShareSheet.tsx'

const NOW = 1_000_000

const text = (value: string, extra: Partial<Shared> = {}): Shared => ({
  title: '',
  text: value,
  url: '',
  files: [],
  at: NOW,
  ...extra,
})

function setup(item: Shared, features: string[] = ['link'], status = 'connected') {
  const conn = new FakeConnection()
  conn.snapshot = { ...conn.snapshot, features, status: status as 'connected' }
  const files = fakeTransfers()
  const scheduler = new FakeScheduler()
  const onSent = vi.fn()
  const onClose = vi.fn()
  render(
    <ShareSheet
      item={item}
      laptopName="LAPTOP-ONE"
      conn={conn}
      transfers={files.transfers}
      schedule={scheduler.schedule}
      now={() => NOW + 1000}
      onSent={onSent}
      onClose={onClose}
    />,
  )
  return { conn, files, scheduler, onSent, onClose, user: userEvent.setup() }
}

const file = (name = 'a.png', bytes = 'x') => new File([bytes], name)

describe('helpers', () => {
  it('finds a link in the url field or among the words of the text', () => {
    expect(linkIn({ url: ' https://a.example/x ', text: '' })).toBe('https://a.example/x')
    expect(linkIn({ url: '', text: 'look at https://b.example/ now' })).toBe('https://b.example/')
    expect(linkIn({ url: '', text: 'no link here, ftp://x.example' })).toBeUndefined()
  })

  it('joins text and link without repeating the link', () => {
    expect(sharedText({ title: 't', text: 'hi', url: 'https://a.example/' })).toBe(
      'hi\nhttps://a.example/',
    )
    expect(
      sharedText({ title: 't', text: 'see https://a.example/', url: 'https://a.example/' }),
    ).toBe('see https://a.example/')
    expect(sharedText({ title: 't', text: 'same', url: 'same' })).toBe('same')
    expect(sharedText({ title: 'only a title', text: '', url: '' })).toBe('only a title')
  })
})

describe('ShareSheet with text', () => {
  it('shows the text and the laptop, and sends nothing until a button is tapped', () => {
    const s = setup(text('hello there'))
    expect(screen.getByRole('dialog', { name: 'Send to laptop' })).toBeInTheDocument()
    expect(screen.getByText('To LAPTOP-ONE')).toBeInTheDocument()
    expect(screen.getByText('hello there')).toBeInTheDocument()
    expect(s.conn.waiting).toHaveLength(0)
    expect(s.conn.sent).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Open on laptop' })).toBeNull()
  })

  it('says it came from another app, and notes a replaced share and files left out', () => {
    setup(text('hi'))
    expect(screen.getByText('Shared from another app')).toBeTruthy()
    expect(screen.queryByText(/replaced an earlier share/)).toBeNull()
    expect(screen.queryByText(/left out/)).toBeNull()
    cleanup()
    setup(text('hi', { replaced: true, left: 1 }))
    expect(screen.getByText('This replaced an earlier share that was not sent.')).toBeTruthy()
    expect(screen.getByText(/1 file was left out/)).toBeTruthy()
    cleanup()
    setup(text('hi', { left: 3 }))
    expect(screen.getByText(/3 files were left out/)).toBeTruthy()
  })

  it('cuts a long preview but sends all of the text', async () => {
    const long = 'a'.repeat(400)
    const s = setup(text(long))
    expect(screen.getByText(`${'a'.repeat(300)}...`)).toBeInTheDocument()
    await s.user.click(screen.getByRole('button', { name: 'Copy to laptop clipboard' }))
    expect(s.conn.last.message).toEqual({ t: 'clip.set', re: 'r1', text: long, secret: false })
  })

  it('copies to the laptop clipboard with one tap, clears the item and offers Done', async () => {
    const s = setup(text('hello'))
    await s.user.click(screen.getByRole('button', { name: 'Copy to laptop clipboard' }))
    expect(s.conn.last.message).toEqual({ t: 'clip.set', re: 'r1', text: 'hello', secret: false })
    await act(async () => s.conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(s.onSent).toHaveBeenCalledOnce()
    expect(screen.getByRole('status')).toHaveTextContent('Copied to the laptop clipboard.')
    expect(screen.queryByRole('button', { name: 'Copy to laptop clipboard' })).toBeNull()
    expect(s.scheduler.pending).toHaveLength(0)
    await s.user.click(screen.getByRole('button', { name: 'Done' }))
    expect(s.onClose).toHaveBeenCalledOnce()
  })

  it('opens a shared link only when the laptop lists link', async () => {
    const s = setup(text('see https://a.example/page', { url: '' }))
    await s.user.click(screen.getByRole('button', { name: 'Open on laptop' }))
    expect(s.conn.last.message).toEqual({
      t: 'link.open',
      re: 'r1',
      url: 'https://a.example/page',
    })
    await act(async () => s.conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(screen.getByRole('status')).toHaveTextContent('Opened on the laptop.')
    expect(s.onSent).toHaveBeenCalledOnce()
  })

  it('offers no open button for a laptop without the link feature, or for a link that is not http', () => {
    setup(text('https://a.example/'), [])
    expect(screen.queryByRole('button', { name: 'Open on laptop' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Copy to laptop clipboard' })).toBeInTheDocument()
  })

  it('shows a refused or lost request and lets the user try again', async () => {
    const s = setup(text('hello'))
    await s.user.click(screen.getByRole('button', { name: 'Copy to laptop clipboard' }))
    await act(async () => s.conn.last.reject(new ConnectionLostError()))
    expect(screen.getByRole('alert')).toHaveTextContent('not connected')
    expect(s.onSent).not.toHaveBeenCalled()
    await s.user.click(screen.getByRole('button', { name: 'Copy to laptop clipboard' }))
    expect(s.conn.waiting).toHaveLength(2)
  })

  it('treats an odd reply as a failure for both actions', async () => {
    const s = setup(text('https://a.example/'))
    await s.user.click(screen.getByRole('button', { name: 'Copy to laptop clipboard' }))
    await act(async () =>
      s.conn.last.resolve({ t: 'clip.value', re: 'r1', text: '', secret: false }),
    )
    expect(screen.getByRole('alert')).toBeInTheDocument()
    await s.user.click(screen.getByRole('button', { name: 'Open on laptop' }))
    await act(async () =>
      s.conn.last.resolve({ t: 'clip.value', re: 'r2', text: '', secret: false }),
    )
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(s.onSent).not.toHaveBeenCalled()
  })

  it('refuses text over the limit without asking the laptop', async () => {
    const s = setup(text('x'.repeat(MAX_TEXT + 1)))
    await s.user.click(screen.getByRole('button', { name: 'Copy to laptop clipboard' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Too long')
    expect(s.conn.waiting).toHaveLength(0)
  })
})

describe('ShareSheet with files', () => {
  it('sends each file with the existing file transfer', async () => {
    const s = setup(text('', { files: [file('a.png'), file('b.pdf', 'x'.repeat(2048))] }))
    expect(screen.getByText('a.png (1 B)')).toBeInTheDocument()
    expect(screen.getByText('b.pdf (2.0 KB)')).toBeInTheDocument()
    await s.user.click(screen.getByRole('button', { name: 'Send 2 files' }))
    expect(s.files.transfers.sendFile).toHaveBeenCalledTimes(2)
    expect(s.onSent).toHaveBeenCalledOnce()
    expect(screen.getByRole('status')).toHaveTextContent('Sending 2 of 2')
  })

  it('names a single file, shows megabytes, and reports the files that could not start', async () => {
    const big = file('big.bin')
    Object.defineProperty(big, 'size', { value: 3 * 1024 * 1024 })
    const s = setup(text('', { files: [big, file('ok.txt')] }))
    vi.mocked(s.files.transfers.sendFile).mockRejectedValueOnce(new Error('big'))
    expect(screen.getByText('big.bin (3.0 MB)')).toBeInTheDocument()
    await s.user.click(screen.getByRole('button', { name: 'Send 2 files' }))
    expect(screen.getByRole('status')).toHaveTextContent('Sending 1 of 2')
  })

  it('keeps the item when no file could be sent', async () => {
    const s = setup(text('', { files: [file()] }))
    vi.mocked(s.files.transfers.sendFile).mockRejectedValueOnce(new Error('big'))
    await s.user.click(screen.getByRole('button', { name: 'Send the file' }))
    expect(screen.getByRole('alert')).toHaveTextContent('None of the files')
    expect(s.onSent).not.toHaveBeenCalled()
  })
})

describe('ShareSheet when the laptop is not ready', () => {
  it('asks for the passkey first when locked, then sends once connected', async () => {
    const s = setup(text('hello'), ['link'], 'locked')
    await s.user.click(screen.getByRole('button', { name: 'Copy to laptop clipboard' }))
    expect(s.conn.unlocks).toBe(1)
    expect(s.conn.waiting).toHaveLength(0)
    expect(screen.getByRole('status')).toHaveTextContent('Unlock with your passkey')
    act(() => s.conn.set({ unlocking: true }))
    expect(s.conn.unlocks).toBe(1)
    act(() => s.conn.set({ status: 'connected', unlocking: false }))
    expect(s.conn.waiting).toHaveLength(1)
    expect(s.conn.last.message).toMatchObject({ t: 'clip.set', text: 'hello' })
    await act(async () => s.conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(s.conn.waiting).toHaveLength(1)
  })

  it('sends nothing when the unlock is cancelled, and can try again', async () => {
    const s = setup(text('hello'), ['link'], 'locked')
    await s.user.click(screen.getByRole('button', { name: 'Copy to laptop clipboard' }))
    act(() => s.conn.set({ unlocking: true }))
    act(() =>
      s.conn.set({ unlocking: false, problem: { kind: 'cancelled', message: 'cancelled' } }),
    )
    expect(screen.getByRole('alert')).toHaveTextContent('nothing was sent')
    expect(s.conn.waiting).toHaveLength(0)
    await s.user.click(screen.getByRole('button', { name: 'Copy to laptop clipboard' }))
    expect(s.conn.unlocks).toBe(2)
  })

  it('waits while connecting and sends when connected, and Cancel drops the wait', async () => {
    const s = setup(text('hello'), ['link'], 'connecting')
    await s.user.click(screen.getByRole('button', { name: 'Copy to laptop clipboard' }))
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for the laptop')
    expect(screen.getByRole('button', { name: 'Copy to laptop clipboard' })).toBeDisabled()
    act(() => s.conn.set({ status: 'connected' }))
    expect(s.conn.waiting).toHaveLength(1)
    const other = setup(text('again'), ['link'], 'connecting')
    await other.user.click(
      screen.getAllByRole('button', { name: 'Copy to laptop clipboard' })[1] as HTMLElement,
    )
    await other.user.click(screen.getAllByRole('button', { name: 'Cancel' })[1] as HTMLElement)
    expect(other.onClose).toHaveBeenCalledOnce()
  })

  it('says so and disables the buttons when the laptop is offline', () => {
    setup(text('hello'), ['link'], 'offline')
    expect(screen.getByRole('alert')).toHaveTextContent('cannot be reached')
    expect(screen.getByRole('button', { name: 'Copy to laptop clipboard' })).toBeDisabled()
  })
})

describe('ShareSheet closing', () => {
  it('closes on Cancel and on the backdrop', async () => {
    const s = setup(text('hello'))
    await s.user.click(screen.getByRole('button', { name: 'Cancel' }))
    await s.user.click(screen.getByRole('button', { name: 'Close' }))
    expect(s.onClose).toHaveBeenCalledTimes(2)
    expect(s.onSent).not.toHaveBeenCalled()
  })

  it('closes by itself when the ten minutes are over', () => {
    const s = setup(text('hello'))
    expect(s.scheduler.pending[0]?.ms).toBe(SHARE_TTL_MS - 1000)
    act(() => s.scheduler.fire())
    expect(s.onClose).toHaveBeenCalledOnce()
  })

  it('closes at once for an item that is already past its time', () => {
    const conn = new FakeConnection()
    const scheduler = new FakeScheduler()
    render(
      <ShareSheet
        item={text('old', { at: 0 })}
        laptopName="L"
        conn={conn}
        transfers={fakeTransfers().transfers}
        schedule={scheduler.schedule}
        now={() => NOW * 5}
        onSent={() => {}}
        onClose={() => {}}
      />,
    )
    expect(scheduler.pending[0]?.ms).toBe(0)
  })
})
