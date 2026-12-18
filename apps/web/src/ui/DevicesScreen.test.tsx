import type { AgentMessage } from '@copy-pasta/protocol'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { ConnectionLostError, RequestError } from '../net/connection.ts'
import { DevicesScreen, formatWhen } from './DevicesScreen.tsx'

const ALL = ['devices', 'devices.manage', 'activity']
const T0 = Date.UTC(2026, 11, 18, 2, 0, 0)

type List = Extract<AgentMessage, { t: 'dev.list' }>
type Activity = Extract<AgentMessage, { t: 'activity.list' }>

function deviceList(selfIsOwner: boolean): Omit<List, 're'> {
  return {
    t: 'dev.list',
    self: 'dev-1',
    devices: [
      { id: 'dev-1', name: 'My Pixel', online: true, unlocked: true, seen: T0, owner: selfIsOwner },
      {
        id: 'dev-2-long-identifier',
        name: 'Tablet',
        online: true,
        unlocked: false,
        seen: T0 - 60_000,
        owner: !selfIsOwner,
      },
      { id: 'dev-3', name: 'Old phone', online: false, unlocked: false, seen: null, owner: false },
    ],
  }
}

const entries: Activity['entries'] = [
  {
    at: T0,
    id: 'dev-2-long-identifier',
    name: 'Tablet',
    action: 'file.received',
    detail: '2.0 KB',
  },
  { at: T0 - 1000, id: 'dev-1', name: 'My Pixel', action: 'clip.read', detail: '' },
  { at: T0 - 2000, id: 'dev-1', name: 'My Pixel', action: 'clip.read', detail: '' },
  { at: T0 - 3000, id: 'dev-1', name: 'My Pixel', action: 'radio.tuned', detail: '' },
]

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

async function open(options: { features?: string[]; owner?: boolean } = {}) {
  const conn = new FakeConnection()
  const onClose = vi.fn()
  const features = options.features ?? ALL
  render(<DevicesScreen conn={conn} features={features} onClose={onClose} />)
  if (features.includes('devices')) await answer(conn, 'dev.get', deviceList(options.owner ?? true))
  if (features.includes('activity'))
    await answer(conn, 'activity.get', { t: 'activity.list', entries })
  return { conn, onClose, user: userEvent.setup() }
}

describe('formatWhen', () => {
  it('writes the time in the time zone it is given', () => {
    expect(formatWhen(T0, 'UTC')).toBe(
      new Date(T0).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'UTC',
      }),
    )
    expect(formatWhen(T0, 'UTC')).not.toBe(formatWhen(T0, 'Asia/Kolkata'))
    expect(formatWhen(T0, 'Asia/Kolkata')).toContain('7:30')
  })

  it('uses the phone time zone when none is given', () => {
    expect(formatWhen(T0)).toBe(
      new Date(T0).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
    )
  })
})

describe('the device list', () => {
  it('asks for the devices and the log, and shows each device in plain words', async () => {
    const { conn } = await open()
    expect(conn.waiting.map((w) => w.message.t)).toEqual(['dev.get', 'activity.get'])
    const items = screen.getAllByRole('listitem').slice(0, 3)
    expect(items[0]).toHaveTextContent('My Pixel')
    expect(items[0]).toHaveTextContent('This device')
    expect(items[0]).toHaveTextContent('Owner')
    expect(items[0]).toHaveTextContent('Online, unlocked')
    expect(items[0]).toHaveTextContent(`Last seen ${formatWhen(T0)}`)
    expect(items[1]).toHaveTextContent('Online, locked')
    expect(items[1]).not.toHaveTextContent('This device')
    expect(items[1]).toHaveTextContent('ID dev-2-lo')
    expect(items[1]).not.toHaveTextContent('dev-2-long-identifier')
    expect(items[2]).toHaveTextContent('Offline')
    expect(items[2]).toHaveTextContent('Last seen unknown')
  })

  it('shows Loading until the laptop answers', () => {
    const conn = new FakeConnection()
    render(<DevicesScreen conn={conn} features={ALL} onClose={() => undefined} />)
    expect(screen.getAllByText('Loading.')).toHaveLength(2)
  })

  it('goes back and refreshes', async () => {
    const { conn, onClose, user } = await open()
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(conn.waiting.map((w) => w.message.t).slice(2)).toEqual(['dev.get', 'activity.get'])
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('shows a problem when the laptop does not answer, and keeps the screen', async () => {
    const conn = new FakeConnection()
    render(<DevicesScreen conn={conn} features={ALL} onClose={() => undefined} />)
    await act(async () => find(conn, 'dev.get').reject(new ConnectionLostError()))
    expect(await screen.findByRole('alert')).toHaveTextContent('The laptop is not connected')
    await act(async () =>
      find(conn, 'activity.get').reject(new RequestError('failed', 'It broke.')),
    )
    expect(screen.getByRole('alert')).toHaveTextContent('It broke.')
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument()
  })

  it('ignores an answer that arrives after the screen closed', async () => {
    const conn = new FakeConnection()
    const view = render(<DevicesScreen conn={conn} features={ALL} onClose={() => undefined} />)
    view.unmount()
    await act(async () => {
      find(conn, 'dev.get').reject(new ConnectionLostError())
      find(conn, 'activity.get').reject(new ConnectionLostError())
    })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('ignores an answer of the wrong kind', async () => {
    const conn = new FakeConnection()
    render(<DevicesScreen conn={conn} features={ALL} onClose={() => undefined} />)
    await act(async () => {
      find(conn, 'dev.get').resolve({ t: 'ok', re: 'r1' })
      find(conn, 'activity.get').resolve({ t: 'ok', re: 'r2' })
    })
    expect(screen.getAllByText('Loading.')).toHaveLength(2)
  })
})

describe('managing other devices', () => {
  it('shows Disconnect and Remove next to other devices only to the owner', async () => {
    await open()
    expect(screen.getByRole('button', { name: 'Disconnect Tablet' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove Tablet' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove Old phone' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Disconnect Old phone' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Disconnect My Pixel' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove My Pixel' })).toBeNull()
  })

  it('shows neither to a device that is not the owner', async () => {
    await open({ owner: false })
    expect(screen.queryByRole('button', { name: /Disconnect|Remove/ })).toBeNull()
  })

  it('shows neither when the laptop does not list devices.manage', async () => {
    await open({ features: ['devices', 'activity'] })
    expect(screen.queryByRole('button', { name: /Disconnect|Remove/ })).toBeNull()
  })

  it('asks before it disconnects, then sends the request and reloads', async () => {
    const { conn, user } = await open()
    await user.click(screen.getByRole('button', { name: 'Disconnect Tablet' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Disconnect Tablet?' })
    expect(dialog).toHaveTextContent('must unlock again')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(conn.waiting.map((w) => w.message.t)).toEqual(['dev.get', 'activity.get'])
    await user.click(screen.getByRole('button', { name: 'Disconnect Tablet' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Disconnect' }),
    )
    expect(find(conn, 'dev.disconnect').message).toEqual({
      t: 'dev.disconnect',
      re: 'r3',
      id: 'dev-2-long-identifier',
    })
    await act(async () => find(conn, 'dev.disconnect').resolve({ t: 'ok', re: 'r3' }))
    expect(conn.waiting.map((w) => w.message.t).slice(3)).toEqual(['dev.get', 'activity.get'])
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('asks before it removes, and says what that means', async () => {
    const { conn, user } = await open()
    await user.click(screen.getByRole('button', { name: 'Remove Old phone' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Remove Old phone?' })
    expect(dialog).toHaveTextContent('paired again')
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    expect(find(conn, 'dev.remove').message).toMatchObject({ t: 'dev.remove', id: 'dev-3' })
  })

  it('shows what the laptop said when it refuses, and loads the list again', async () => {
    const { conn, user } = await open()
    await user.click(screen.getByRole('button', { name: 'Remove Tablet' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }),
    )
    await act(async () =>
      find(conn, 'dev.remove').reject(new RequestError('forbidden', 'Only the owner can do that.')),
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Only the owner can do that.')
    expect(conn.waiting.at(-1)?.message.t).toBe('activity.get')
  })

  it('clears an old problem after a request that works', async () => {
    const { conn, user } = await open()
    await user.click(screen.getByRole('button', { name: 'Remove Tablet' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }),
    )
    await act(async () => find(conn, 'dev.remove').reject(new RequestError('x', 'Nope.')))
    await user.click(screen.getByRole('button', { name: 'Remove Tablet' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }),
    )
    await act(async () => find(conn, 'dev.remove').resolve({ t: 'ok', re: 'r' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('the activity list', () => {
  it('shows the entries in the time zone of the phone, and an action it does not know as it is', async () => {
    await open()
    const items = screen.getAllByRole('listitem').slice(3)
    expect(items).toHaveLength(4)
    expect(items[0]).toHaveTextContent(`${formatWhen(T0)}Tablet received a file (2.0 KB)`)
    expect(items[1]).toHaveTextContent('My Pixel read the clipboard')
    expect(items[3]).toHaveTextContent('My Pixel radio.tuned')
  })

  it('says so when nothing was logged', async () => {
    const conn = new FakeConnection()
    render(<DevicesScreen conn={conn} features={['activity']} onClose={() => undefined} />)
    await answer(conn, 'activity.get', { t: 'activity.list', entries: [] })
    expect(screen.getByText('No activity yet.')).toBeInTheDocument()
    expect(
      screen.getByText('Unlocks, copies and opens on the laptop show here.'),
    ).toBeInTheDocument()
  })

  it('filters by device and asks the laptop for just that device', async () => {
    const { conn, user } = await open()
    await user.selectOptions(screen.getByLabelText('Show activity of'), 'Tablet')
    expect(find(conn, 'activity.get').message).toMatchObject({
      t: 'activity.get',
      device: 'dev-2-long-identifier',
    })
    await user.selectOptions(screen.getByLabelText('Show activity of'), 'All devices')
    expect(find(conn, 'activity.get').message).toEqual({ t: 'activity.get', re: 'r4' })
  })

  it('offers the devices seen in the log when the laptop lists no devices', async () => {
    const conn = new FakeConnection()
    render(<DevicesScreen conn={conn} features={['activity']} onClose={() => undefined} />)
    await answer(conn, 'activity.get', { t: 'activity.list', entries })
    const options = within(screen.getByLabelText('Show activity of'))
      .getAllByRole('option')
      .map((option) => option.textContent)
    expect(options).toEqual(['All devices', 'Tablet', 'My Pixel'])
    expect(screen.queryByText('Devices')).toBeNull()
  })

  it('asks for no log when the laptop lists none', async () => {
    const { conn } = await open({ features: ['devices'] })
    expect(conn.waiting.map((w) => w.message.t)).toEqual(['dev.get'])
    expect(screen.queryByText('Activity')).toBeNull()
  })
})
