import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { FakeViewport, fakeTerminals } from '../../test/fake-terminal.ts'
import { fakeTransfers } from '../../test/fake-transfers.ts'
import { FakeScheduler } from '../../test/scheduler.ts'
import { Session, type SessionServices } from './Session.tsx'

function setup(share?: SessionServices['share'], selectedId = 'a') {
  const conn = new FakeConnection()
  const files = fakeTransfers()
  const terminals = fakeTerminals()
  const viewport = new FakeViewport()
  const scheduler = new FakeScheduler()
  const onForget = vi.fn()
  const onSelect = vi.fn()
  const onAdd = vi.fn()
  const services = {
    conn,
    transfers: files.transfers,
    save: vi.fn(async () => {}),
    createTerminal: terminals.create,
    viewport,
    clipboard: { readText: async () => '', writeText: async () => {} },
    schedule: scheduler.schedule,
    commands: { load: async () => [], save: async () => {} },
    laptops: {
      choices: [
        { id: 'a', name: 'Laptop 1' },
        { id: 'b', name: 'Laptop 2' },
      ],
      selectedId,
      onSelect,
    },
    onAdd,
    onForget,
    share,
  }
  const view = render(<Session services={services} />)
  return {
    conn,
    files,
    viewport,
    onForget,
    onSelect,
    onAdd,
    view,
    scheduler,
    user: userEvent.setup(),
  }
}

describe('waiting questions', () => {
  const waiting = (id: string) => ({
    id,
    tool: 'Bash',
    term: null,
    label: 'zsh 1',
    at: 1,
    detail: 'ls',
  })

  it('shows the waiting bar and a count on More while questions wait, and Review opens the sheet', async () => {
    const { conn, user } = setup()
    act(() => conn.set({ features: ['approve'] }))
    await act(async () =>
      conn.last.resolve({ t: 'ask.list', re: 'r1', asks: [waiting('A'), waiting('B')] }),
    )
    expect(screen.getByText('2 requests waiting')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'More, 2 requests waiting' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Later' }))
    await user.click(screen.getByRole('button', { name: 'Later' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Review' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('shows no bar or count when nothing waits', async () => {
    const { conn } = setup()
    act(() => conn.set({ features: ['approve'] }))
    await act(async () => conn.last.resolve({ t: 'ask.list', re: 'r1', asks: [] }))
    expect(screen.queryByRole('button', { name: 'Review' })).toBeNull()
    expect(screen.getByRole('tab', { name: 'More' })).toBeInTheDocument()
  })
})

describe('laptop features', () => {
  it('asks nothing and shows no status or link field from a laptop that lists no features', () => {
    const { conn } = setup()
    expect(conn.waiting).toHaveLength(0)
    expect(screen.queryByLabelText('Link to open')).toBeNull()
    expect(screen.queryByText(/ up /)).toBeNull()
  })

  it('shows the status under More when the laptop lists status', async () => {
    const { conn, user } = setup()
    act(() => conn.set({ features: ['status'] }))
    expect(conn.last.message).toEqual({ t: 'status.get', re: 'r1' })
    await act(async () =>
      conn.last.resolve({
        t: 'status.info',
        re: 'r1',
        uptime: 2 * 86400,
        battery: { percent: 34, charging: true },
      }),
    )
    expect(screen.getByText('34% · charging · up 2 d')).not.toBeVisible()
    await user.click(screen.getByRole('tab', { name: 'More' }))
    expect(screen.getByText('34% · charging · up 2 d')).toBeVisible()
    expect(screen.queryByLabelText('Link to open')).toBeNull()
  })

  it('shows the link field when the laptop lists link, and asks for no status', () => {
    const { conn } = setup()
    act(() => conn.set({ features: ['link', 'something-new'] }))
    expect(screen.getByLabelText('Link to open')).toBeInTheDocument()
    expect(conn.waiting).toHaveLength(0)
  })

  it('stops asking and hides the status when the phone locks', async () => {
    const { conn, scheduler } = setup()
    act(() => conn.set({ features: ['status'] }))
    await act(async () =>
      conn.last.resolve({ t: 'status.info', re: 'r1', uptime: 100, battery: null }),
    )
    act(() => conn.set({ status: 'locked' }))
    expect(screen.queryByText(/ up /)).toBeNull()
    expect(scheduler.pending).toHaveLength(0)
  })
})

describe('devices and activity', () => {
  async function openDevices(features: string[]) {
    const ctx = setup()
    act(() => ctx.conn.set({ features }))
    await ctx.user.click(screen.getByRole('tab', { name: 'More' }))
    await ctx.user.click(screen.getByRole('button', { name: 'Devices and activity' }))
    return ctx
  }

  it('offers no way in when the laptop lists neither feature', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('tab', { name: 'More' }))
    expect(screen.queryByRole('button', { name: 'Devices and activity' })).toBeNull()
  })

  it.each([['devices'], ['activity']])(
    'opens the screen when the laptop lists %s',
    async (name) => {
      const { conn, user } = await openDevices([name])
      expect(screen.getByRole('region', { name: 'Devices' })).toBeInTheDocument()
      expect(conn.waiting).toHaveLength(1)
      await user.click(screen.getByRole('button', { name: 'Back' }))
      expect(screen.queryByRole('region', { name: 'Devices' })).toBeNull()
      expect(screen.getByRole('tab', { name: 'Terminal' })).toBeInTheDocument()
    },
  )

  it('closes the screen when the phone locks, and does not bring it back', async () => {
    const { conn } = await openDevices(['devices'])
    act(() => conn.set({ status: 'locked' }))
    expect(screen.queryByRole('region', { name: 'Devices' })).toBeNull()
    act(() => conn.set({ status: 'connected' }))
    expect(screen.queryByRole('region', { name: 'Devices' })).toBeNull()
  })
})

describe('the Screen tab', () => {
  beforeEach(() => {
    URL.createObjectURL = () => 'blob:s'
    URL.revokeObjectURL = () => undefined
  })

  const tabNames = () => screen.getAllByRole('tab').map((tab) => tab.textContent)

  it('is hidden until the laptop lists what it can do, and says so when screen is missing', async () => {
    const { conn, user } = setup()
    expect(tabNames()).not.toContain('Screen')
    act(() => conn.set({ features: ['link', 'input', 'open.path'] }))
    expect(tabNames()).toEqual(['Clipboard', 'Files', 'Terminal', 'Screen', 'More'])
    await user.click(screen.getByRole('tab', { name: 'Screen' }))
    expect(conn.waiting).toHaveLength(0)
    expect(screen.getByText("This laptop can't share its screen yet.")).toBeVisible()
    expect(screen.getByText('Update copy-pasta on the laptop.')).toBeVisible()
    expect(screen.queryByLabelText('Text to type')).toBeNull()
  })

  it('appears after Terminal and reads the screen only when it is opened', async () => {
    const { conn, user } = setup()
    act(() => conn.set({ features: ['screen', 'input', 'open.path'] }))
    expect(tabNames()).toEqual(['Clipboard', 'Files', 'Terminal', 'Screen', 'More'])
    expect(conn.waiting).toHaveLength(0)
    await user.click(screen.getByRole('tab', { name: 'Screen' }))
    expect(conn.last.message).toEqual({ t: 'screen.get', re: 'r1' })
    expect(screen.getByLabelText('Type on the laptop')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'More screen actions' }))
    expect(screen.getByRole('menuitem', { name: 'Open a folder or file' })).toBeInTheDocument()
  })

  it('shows only the picture when the laptop lists screen alone', async () => {
    const { conn, user } = setup()
    act(() => conn.set({ features: ['screen'] }))
    await user.click(screen.getByRole('tab', { name: 'Screen' }))
    expect(screen.queryByLabelText('Type on the laptop')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'More screen actions' }))
    expect(screen.queryByRole('menuitem', { name: 'Open a folder or file' })).toBeNull()
  })

  it('shows the Unlock laptop button only when the laptop lists unlock', async () => {
    const { conn, user } = setup()
    act(() => conn.set({ features: ['screen'] }))
    await user.click(screen.getByRole('tab', { name: 'Screen' }))
    await user.click(screen.getByRole('button', { name: 'More screen actions' }))
    expect(screen.queryByRole('menuitem', { name: 'Unlock laptop' })).toBeNull()
    act(() => conn.set({ features: ['screen', 'unlock'] }))
    expect(screen.getByRole('menuitem', { name: 'Unlock laptop' })).toBeInTheDocument()
  })

  it('drops the picture when another tab is chosen and when the phone locks', async () => {
    const { conn, user } = setup()
    act(() => conn.set({ features: ['screen'] }))
    await user.click(screen.getByRole('tab', { name: 'Screen' }))
    await act(async () => {
      conn.emit({ t: 'screen.part', shot: 'r1', index: 0, data: 'AAAA' })
      conn.last.resolve({
        t: 'screen.image',
        re: 'r1',
        parts: 1,
        bytes: 3,
        width: 100,
        height: 50,
        left: 0,
        top: 0,
        desktopWidth: 100,
        desktopHeight: 50,
      })
    })
    expect(screen.getByRole('img', { name: 'The laptop screen' })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'More' }))
    expect(screen.queryByRole('img')).toBeNull()
    await user.click(screen.getByRole('tab', { name: 'Screen' }))
    expect(conn.waiting).toHaveLength(2)
    act(() => conn.set({ status: 'locked' }))
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('explains on the Screen tab when a laptop that no longer lists screen is reached', async () => {
    const { conn, user } = setup()
    act(() => conn.set({ features: ['screen'] }))
    await user.click(screen.getByRole('tab', { name: 'Screen' }))
    act(() => conn.set({ features: ['status'] }))
    expect(screen.getByRole('tab', { name: 'Screen' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText("This laptop can't share its screen yet.")).toBeVisible()
    act(() => conn.set({ features: ['screen'] }))
    expect(screen.queryByText("This laptop can't share its screen yet.")).toBeNull()
  })

  it('keeps the choice while the laptop has not said what it lists', async () => {
    const { conn, user } = setup()
    act(() => conn.set({ features: ['screen'] }))
    await user.click(screen.getByRole('tab', { name: 'Screen' }))
    act(() => conn.set({ features: undefined }))
    expect(tabNames()).toEqual(['Clipboard', 'Files', 'Terminal', 'More'])
    expect(screen.queryByRole('tabpanel', { name: 'Clipboard' })).toBeNull()
    act(() => conn.set({ features: ['screen'] }))
    expect(screen.getByRole('tab', { name: 'Screen' })).toHaveAttribute('aria-selected', 'true')
  })
})

describe('Session', () => {
  it('shows the four tabs once connected, with Clipboard first', () => {
    setup()
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Clipboard', 'Files', 'Terminal', 'More'])
    expect(screen.getByRole('tab', { name: 'Clipboard' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: 'Clipboard' })).toBeInTheDocument()
  })

  it('switches tabs', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('tab', { name: 'More' }))
    expect(screen.getByRole('tab', { name: 'More' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: 'More' })).toBeInTheDocument()
    expect(screen.queryByRole('tabpanel', { name: 'Clipboard' })).toBeNull()
    await user.click(screen.getByRole('tab', { name: 'Files' }))
    expect(screen.getByLabelText('Choose files')).toBeInTheDocument()
  })

  describe('clipboard history', () => {
    async function listed() {
      const ctx = setup()
      await ctx.user.click(screen.getByRole('button', { name: 'Show history' }))
      await act(async () =>
        ctx.conn.last.resolve({
          t: 'clip.list',
          re: 'r1',
          state: 'available',
          items: [
            {
              id: '{0A1B2C3D-4E5F-6789-ABCD-EF0123456789}',
              kind: 'text',
              at: 1,
              preview: 'private words',
              cut: false,
            },
          ],
        }),
      )
      expect(screen.getByText('private words')).toBeInTheDocument()
      return ctx
    }

    it('is dropped when the phone leaves the Clipboard tab', async () => {
      const { user } = await listed()
      await user.click(screen.getByRole('tab', { name: 'More' }))
      expect(screen.queryByText('private words')).toBeNull()
    })

    it.each(['locked', 'connecting', 'offline'] as const)(
      'is dropped when the phone is %s',
      async (status) => {
        const { conn } = await listed()
        act(() => conn.set({ status }))
        expect(screen.queryByText('private words')).toBeNull()
        act(() => conn.set({ status: 'connected' }))
        expect(screen.queryByText('private words')).toBeNull()
        expect(screen.getByRole('button', { name: 'Show history' })).toBeEnabled()
      },
    )
  })

  it('shows the connected state with a Lock button, and Lock locks', async () => {
    const { conn, user } = setup()
    expect(screen.getByRole('status')).toHaveTextContent('Connected')
    await user.click(screen.getByRole('button', { name: 'Lock' }))
    expect(conn.locks).toBe(1)
  })

  it('shows one Unlock button instead of the tabs while locked', async () => {
    const { conn, user } = setup()
    act(() => conn.set({ status: 'locked' }))
    expect(screen.getByRole('status')).toHaveTextContent(/^Locked$/)
    expect(screen.getByRole('heading', { name: 'Locked' })).toBeInTheDocument()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.queryByRole('tabpanel')).toBeNull()
    expect(conn.unlocks).toBe(0)
    await user.click(screen.getByRole('button', { name: 'Unlock' }))
    expect(conn.unlocks).toBe(1)
  })

  it.each(['connecting', 'offline', 'identity-failed', 'unpaired'] as const)(
    'hides the tabs while %s',
    (status) => {
      const { conn } = setup()
      act(() => conn.set({ status }))
      expect(screen.queryByRole('tab')).toBeNull()
      expect(screen.queryByRole('tabpanel')).toBeNull()
    },
  )

  it('offers Try again when the laptop no longer accepts the phone', async () => {
    const { conn, user } = setup()
    act(() => conn.set({ status: 'unpaired' }))
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(conn.starts).toBe(1)
  })

  it('keeps what the user typed across a reconnect', async () => {
    const { conn, user } = setup()
    await user.type(screen.getByLabelText('Text to send'), 'draft')
    act(() => conn.set({ status: 'offline' }))
    act(() => conn.set({ status: 'connected', epoch: 2 }))
    expect(screen.getByLabelText('Text to send')).toHaveValue('draft')
  })

  it('passes laptop messages to the file transfers', () => {
    const { conn, files } = setup()
    act(() => conn.emit({ t: 'file.ack', id: 'AAAAAAAAAAAAAAAAAAAAAA', offset: 0 }))
    expect(files.transfers.handle).toHaveBeenCalledWith({
      t: 'file.ack',
      id: 'AAAAAAAAAAAAAAAAAAAAAA',
      offset: 0,
    })
  })

  it('pauses transfers when the connection drops and resumes them when it is back', () => {
    const { conn, files } = setup()
    expect(files.transfers.resume).toHaveBeenCalledTimes(1)
    act(() => conn.set({ status: 'connecting' }))
    expect(files.transfers.pause).toHaveBeenCalledTimes(1)
    act(() => conn.set({ status: 'connected', epoch: 2 }))
    expect(files.transfers.resume).toHaveBeenCalledTimes(2)
  })

  it('sizes itself to the visible area so the keyboard does not cover the terminal', () => {
    const { viewport, view } = setup()
    expect(view.container.querySelector('.app')).toHaveStyle({ height: '700px' })
    act(() => viewport.change(320))
    expect(view.container.querySelector('.app')).toHaveStyle({ height: '320px' })
  })

  it('has a More tab that can forget the laptop', async () => {
    const { onForget, user } = setup()
    await user.click(screen.getByRole('tab', { name: 'More' }))
    await user.click(screen.getByRole('button', { name: 'Forget this laptop' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Forget' }),
    )
    expect(onForget).toHaveBeenCalledOnce()
  })
})

describe('the bars', () => {
  it('keeps the laptop name, the tab bar and the panel in one column', () => {
    const { view } = setup()
    const app = view.container.querySelector('.app')
    expect([...(app?.children ?? [])].map((child) => child.className.split(' ')[0])).toEqual([
      'topbar',
      'panel-area',
      'panel-area',
      'panel-area',
      'panel-area',
      'tabbar',
    ])
  })

  it('offers Add and Forget below the message while the laptop cannot be reached', async () => {
    const { conn, onAdd, onForget, user } = setup()
    act(() => conn.set({ status: 'offline' }))
    expect(screen.getByRole('status')).toHaveTextContent(/^Offline$/)
    await user.click(screen.getByRole('button', { name: 'Add a laptop' }))
    expect(onAdd).toHaveBeenCalledOnce()
    await user.click(screen.getByRole('button', { name: 'Forget this laptop' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Forget' }),
    )
    expect(onForget).toHaveBeenCalledOnce()
  })

  it('has one Forget button at a time', async () => {
    const { conn, user } = setup()
    await user.click(screen.getByRole('tab', { name: 'More' }))
    expect(screen.getAllByRole('button', { name: 'Forget this laptop' })).toHaveLength(1)
    act(() => conn.set({ status: 'locked' }))
    expect(screen.getAllByRole('button', { name: 'Forget this laptop' })).toHaveLength(1)
  })

  it('hides the tab bar while the keyboard is up over a text field, and brings it back', async () => {
    const { viewport, user } = setup()
    // A short screen with nothing typed into is a rotated phone, not a keyboard.
    act(() => viewport.change(300))
    expect(screen.getByRole('tablist')).toBeInTheDocument()
    act(() => viewport.change(700))
    await user.click(screen.getByLabelText('Text to send'))
    act(() => viewport.change(300))
    expect(screen.queryByRole('tablist')).toBeNull()
    act(() => viewport.change(700))
    expect(screen.getByRole('tablist')).toBeInTheDocument()
  })

  it('keeps the tab bar when a field has focus but the screen did not shrink', async () => {
    const { viewport, user } = setup()
    await user.click(screen.getByLabelText('Text to send'))
    act(() => viewport.change(600))
    expect(screen.getByRole('tablist')).toBeInTheDocument()
  })
})

describe('several laptops and sharing', () => {
  it('shows the laptop switcher in every state, and switches', async () => {
    const { conn, onSelect, user } = setup()
    act(() => conn.set({ status: 'offline' }))
    await user.click(screen.getByRole('button', { name: /Change laptop/ }))
    await user.click(screen.getByRole('button', { name: 'Laptop 2' }))
    expect(onSelect).toHaveBeenCalledWith('b')
  })

  it('names the laptop in use by the name it reports', () => {
    const { conn } = setup()
    act(() => conn.set({ host: 'LAPTOP-EXAMPLE' }))
    expect(screen.getByRole('button', { name: /Change laptop/ })).toHaveTextContent(
      'LAPTOP-EXAMPLE',
    )
  })

  it('adds a laptop from More', async () => {
    const { onAdd, user } = setup()
    await user.click(screen.getByRole('tab', { name: 'More' }))
    await user.click(screen.getByRole('button', { name: 'Add a laptop' }))
    expect(onAdd).toHaveBeenCalledOnce()
  })

  it('shows the share sheet over the session, addressed to the laptop in use', () => {
    const item = { title: '', text: 'shared words', url: '', files: [], at: Date.now() }
    setup({ item, now: Date.now, onSent: vi.fn(), onClose: vi.fn() })
    expect(screen.getByRole('dialog', { name: 'Send to laptop' })).toBeInTheDocument()
    expect(screen.getByText('To LAPTOP')).toBeInTheDocument()
    expect(screen.getByText('shared words')).toBeInTheDocument()
  })

  it('shows no name in the share sheet for a selection it does not know', () => {
    const item = { title: '', text: 'x', url: '', files: [], at: Date.now() }
    setup({ item, now: Date.now, onSent: vi.fn(), onClose: vi.fn() }, 'zzz')
    expect(screen.getByText('To')).toBeInTheDocument()
  })
})
