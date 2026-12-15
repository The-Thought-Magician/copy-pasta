import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Transfers, TransferView } from '../net/transfers.ts'
import { TooLargeError } from '../net/transfers.ts'
import { FilesTab } from './FilesTab.tsx'

function fakeTransfers(initial: TransferView[] = []) {
  let items = initial
  const listeners = new Set<() => void>()
  const transfers: Transfers = {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => items,
    sendFile: vi.fn(async () => {}),
    accept: vi.fn(),
    decline: vi.fn(),
    cancel: vi.fn(),
    handle: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  }
  return {
    transfers,
    set(next: TransferView[]) {
      items = next
      for (const listener of listeners) listener()
    },
  }
}

const view = (change: Partial<TransferView>): TransferView => ({
  id: 'f1',
  name: 'report.pdf',
  size: 2_500_000,
  direction: 'send',
  status: 'active',
  progress: 1_048_576,
  reason: undefined,
  blob: undefined,
  ...change,
})

function setup(items: TransferView[] = []) {
  const fake = fakeTransfers(items)
  const save = vi.fn(async () => {})
  render(<FilesTab transfers={fake.transfers} save={save} />)
  return { ...fake, save, user: userEvent.setup() }
}

describe('picking files', () => {
  it('sends each picked file', async () => {
    const s = setup()
    const a = new File(['a'], 'a.txt')
    const b = new File(['b'], 'b.txt')
    await s.user.upload(screen.getByLabelText('Send files to laptop'), [a, b])
    expect(s.transfers.sendFile).toHaveBeenCalledTimes(2)
    expect(s.transfers.sendFile).toHaveBeenCalledWith(a)
    expect(s.transfers.sendFile).toHaveBeenCalledWith(b)
  })

  it('names a file that is over 100 MB and sends the rest', async () => {
    const s = setup()
    vi.mocked(s.transfers.sendFile).mockRejectedValueOnce(new TooLargeError())
    await s.user.upload(screen.getByLabelText('Send files to laptop'), [
      new File(['x'], 'big.iso'),
      new File(['y'], 'small.txt'),
    ])
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'big.iso is larger than 100 MB, so it was not sent.',
    )
    expect(s.transfers.sendFile).toHaveBeenCalledTimes(2)
  })

  it('names a file it could not read', async () => {
    const s = setup()
    vi.mocked(s.transfers.sendFile).mockRejectedValueOnce(new Error('read'))
    await s.user.upload(screen.getByLabelText('Send files to laptop'), new File(['x'], 'gone.txt'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not read gone.txt.')
  })

  it('ignores a change that carries no files', () => {
    const s = setup()
    const input = screen.getByLabelText('Send files to laptop')
    Object.defineProperty(input, 'files', { value: null, configurable: true })
    fireEvent.change(input)
    expect(s.transfers.sendFile).not.toHaveBeenCalled()
  })

  it('lets the same file be picked again', async () => {
    const s = setup()
    const input = screen.getByLabelText('Send files to laptop') as HTMLInputElement
    await s.user.upload(input, new File(['x'], 'a.txt'))
    expect(input.value).toBe('')
  })
})

describe('the list', () => {
  it('says there is nothing yet', () => {
    setup()
    expect(screen.getByText('No files yet.')).toBeInTheDocument()
  })

  it('shows progress with a label, and cancels', async () => {
    const s = setup([view({})])
    const item = screen.getByRole('listitem')
    expect(within(item).getByText('report.pdf')).toBeInTheDocument()
    expect(within(item).getByText('Sending, 1.0 MB of 2.4 MB')).toBeInTheDocument()
    const bar = within(item).getByRole('progressbar', { name: 'report.pdf progress' })
    expect(bar).toHaveAttribute('value', '1048576')
    expect(bar).toHaveAttribute('max', '2500000')
    await s.user.click(within(item).getByRole('button', { name: 'Cancel report.pdf' }))
    expect(s.transfers.cancel).toHaveBeenCalledWith('f1')
  })

  it('shows an empty file without dividing by zero', () => {
    setup([view({ size: 0, progress: 0 })])
    expect(screen.getByRole('progressbar')).toHaveAttribute('max', '1')
  })

  it('shows a download as Receiving, and small sizes in bytes and KB', () => {
    setup([
      view({ direction: 'receive', size: 900, progress: 100 }),
      view({ id: 'f2', direction: 'receive', size: 20_480, progress: 2048 }),
    ])
    expect(screen.getByText('Receiving, 100 B of 900 B')).toBeInTheDocument()
    expect(screen.getByText('Receiving, 2.0 KB of 20.0 KB')).toBeInTheDocument()
  })

  it('waits for the user to accept an offered file', async () => {
    const s = setup([view({ direction: 'receive', status: 'offered', progress: 0 })])
    expect(screen.getByText('The laptop wants to send you this file, 2.4 MB.')).toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).toBeNull()
    await s.user.click(screen.getByRole('button', { name: 'Accept report.pdf' }))
    await s.user.click(screen.getByRole('button', { name: 'Decline report.pdf' }))
    expect(s.transfers.accept).toHaveBeenCalledWith('f1')
    expect(s.transfers.decline).toHaveBeenCalledWith('f1')
  })

  it('says a paused transfer is waiting for the connection', () => {
    setup([view({ status: 'paused' })])
    expect(
      screen.getByText('Waiting for the connection. It will carry on by itself.'),
    ).toBeInTheDocument()
  })

  it('offers Save for a received file and reports a save problem', async () => {
    const blob = new Blob(['hi'])
    const s = setup([view({ direction: 'receive', status: 'done', progress: 2_500_000, blob })])
    expect(screen.getByText('Received')).toBeInTheDocument()
    await s.user.click(screen.getByRole('button', { name: 'Save report.pdf' }))
    expect(s.save).toHaveBeenCalledWith(blob, 'report.pdf')
    s.save.mockRejectedValueOnce(new Error('no'))
    await s.user.click(screen.getByRole('button', { name: 'Save report.pdf' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save report.pdf.')
  })

  it('shows a finished upload', () => {
    setup([view({ status: 'done' })])
    expect(screen.getByText('Sent')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it.each([
    ['cancelled', undefined, 'Cancelled'],
    ['cancelled', 'declined', 'Cancelled: declined'],
    ['failed', 'hash', 'Failed: the file arrived damaged. Send it again.'],
    ['failed', 'io', 'Failed: the file could not be read or stored.'],
    ['failed', 'protocol', 'Failed: the laptop and phone disagreed. Send it again.'],
    ['failed', 'odd', 'Failed: odd'],
    ['failed', undefined, 'Failed'],
  ] as const)('shows %s with reason %s', (status, reason, text) => {
    setup([view({ status, reason })])
    expect(screen.getByText(text)).toBeInTheDocument()
  })

  it('updates when a transfer changes', async () => {
    const s = setup([view({ progress: 0 })])
    act(() => s.set([view({ progress: 2_500_000, status: 'done' })]))
    expect(await screen.findByText('Sent')).toBeInTheDocument()
  })
})
