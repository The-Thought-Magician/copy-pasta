import type { SystemInfo } from '@copy-pasta/protocol'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { ConnectionLostError, RequestError } from '../net/connection.ts'
import { PowerTab } from './PowerTab.tsx'

// Opens the sheet from the row in More and taps one action.
async function choose(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(screen.getByRole('button', { name: 'Power…' }))
  const sheet = screen.getByRole('dialog', { name: 'Power — LAPTOP' })
  await user.click(within(sheet).getByRole('button', { name: new RegExp(`^${label}`) }))
}

function setup() {
  const conn = new FakeConnection()
  render(<PowerTab conn={conn} />)
  return { conn, user: userEvent.setup() }
}

const ACTIONS = [
  ['Shut down', 'shutdown', 'must be woken by hand'],
  ['Restart', 'restart', 'reconnects by itself'],
  ['Sleep', 'sleep', 'must be woken by hand'],
  ['Hibernate', 'hibernate', 'must be woken by hand'],
  ['Lock screen', 'lock', 'keep running'],
] as const

describe('PowerTab', () => {
  it('has one Power row and no action outside the sheet', () => {
    setup()
    expect(screen.getByRole('button', { name: 'Power…' })).toBeInTheDocument()
    for (const [label] of ACTIONS) {
      expect(screen.queryByRole('button', { name: new RegExp(`^${label}`) })).toBeNull()
    }
  })

  it('lists the five actions with a line each, and Shut down and Restart in red', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'Power…' }))
    const sheet = screen.getByRole('dialog', { name: 'Power — LAPTOP' })
    const rows = within(sheet).getAllByRole('button')
    expect(rows.map((row) => row.querySelector('.list-label')?.firstChild?.textContent)).toEqual([
      'Shut down',
      'Restart',
      'Sleep',
      'Hibernate',
      'Lock screen',
    ])
    expect(sheet).toHaveTextContent('Wakes on a key press at the laptop.')
    expect(rows.map((row) => row.classList.contains('danger'))).toEqual([
      true,
      true,
      false,
      false,
      false,
    ])
  })

  it('closes the sheet on Escape without sending anything', async () => {
    const { conn, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Power…' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(conn.waiting).toEqual([])
  })

  it.each(ACTIONS)(
    'asks before it does %s and says what will happen',
    async (label, action, effect) => {
      const { conn, user } = setup()
      await choose(user, label)
      const dialog = screen.getByRole('alertdialog')
      expect(dialog).toHaveTextContent(effect)
      expect(conn.waiting).toEqual([])
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('alertdialog')).toBeNull()
      expect(conn.waiting).toEqual([])
      await choose(user, label)
      await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: label }))
      expect(conn.last.message).toEqual({ t: 'power', re: 'r1', action })
    },
  )

  it.each([
    ['Shut down', 'Shut down LAPTOP?'],
    ['Restart', 'Restart LAPTOP?'],
    ['Sleep', 'Put LAPTOP to sleep?'],
    ['Hibernate', 'Hibernate LAPTOP?'],
    ['Lock screen', 'Lock the screen of LAPTOP?'],
  ])('names the laptop in the dialog title for %s', async (label, title) => {
    const { user } = setup()
    await choose(user, label)
    expect(screen.getByRole('alertdialog', { name: title })).toBeInTheDocument()
  })

  it('has a name for a laptop that has not told its name yet', async () => {
    const conn = new FakeConnection()
    conn.set({ host: '' })
    render(<PowerTab conn={conn} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Power…' }))
    expect(screen.getByRole('dialog', { name: 'Power — this laptop' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Hibernate/ }))
    expect(screen.getByRole('alertdialog', { name: 'Hibernate this laptop?' })).toBeInTheDocument()
  })

  it('shows the laptop going offline after shut down as expected, not as an error', async () => {
    const { conn, user } = setup()
    await choose(user, 'Shut down')
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Shut down' }),
    )
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Sent. The laptop will go offline now.',
    )
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('treats a lost connection after a power-off action as the laptop going offline', async () => {
    const { conn, user } = setup()
    await choose(user, 'Sleep')
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Sleep' }))
    await act(async () => conn.last.reject(new ConnectionLostError()))
    expect(await screen.findByRole('status')).toHaveTextContent(
      'The laptop went offline, as expected.',
    )
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('confirms a screen lock plainly', async () => {
    const { conn, user } = setup()
    await choose(user, 'Lock screen')
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Lock screen' }),
    )
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(await screen.findByRole('status')).toHaveTextContent('The laptop screen is locked.')
  })

  it('shows a real error for the screen lock when the connection is lost', async () => {
    const { conn, user } = setup()
    await choose(user, 'Lock screen')
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Lock screen' }),
    )
    await act(async () => conn.last.reject(new ConnectionLostError()))
    expect(await screen.findByRole('alert')).toHaveTextContent('The laptop is not connected')
  })

  it('shows what the laptop said when it refuses', async () => {
    const { conn, user } = setup()
    await choose(user, 'Restart')
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Restart' }),
    )
    await act(async () => conn.last.reject(new RequestError('busy', 'The laptop is busy.')))
    expect(await screen.findByRole('alert')).toHaveTextContent('The laptop is busy.')
  })

  it('disables the row while an action is running', async () => {
    const { conn, user } = setup()
    await choose(user, 'Restart')
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Restart' }),
    )
    expect(screen.getByRole('button', { name: 'Power…' })).toBeDisabled()
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(screen.getByRole('button', { name: 'Power…' })).toBeEnabled()
  })
})

describe('PowerTab on other systems', () => {
  const linux: SystemInfo = { os: 'linux', power: ['shutdown', 'sleep', 'lock'], shells: ['zsh'] }
  const mac: SystemInfo = { os: 'darwin', power: ['sleep', 'lock'], shells: ['zsh'] }

  function setupOn(system: SystemInfo) {
    const conn = new FakeConnection()
    conn.set({ system })
    render(<PowerTab conn={conn} />)
    return { conn, user: userEvent.setup() }
  }

  async function listed(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'Power…' }))
    const sheet = screen.getByRole('dialog')
    return within(sheet)
      .getAllByRole('button')
      .map((button) => button.querySelector('.list-label')?.firstChild?.textContent)
  }

  it('offers only what the laptop can do', async () => {
    const { user } = setupOn(linux)
    expect(await listed(user)).toEqual(['Shut down', 'Sleep', 'Lock screen'])
  })

  it('shows the actions that the laptop adds when it tells the phone later', async () => {
    const conn = new FakeConnection()
    render(<PowerTab conn={conn} />)
    const user = userEvent.setup()
    expect(await listed(user)).toHaveLength(5)
    await user.keyboard('{Escape}')
    act(() => conn.set({ system: mac }))
    expect(await listed(user)).toHaveLength(2)
  })

  it('does not call the screen a Windows screen', async () => {
    const { user } = setupOn(linux)
    await choose(user, 'Lock screen')
    expect(screen.getByRole('alertdialog')).toHaveTextContent('The laptop screen locks.')
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent('Windows')
  })

  it('tells the truth about locking on a Mac', async () => {
    const { conn, user } = setupOn(mac)
    await choose(user, 'Lock screen')
    expect(screen.getByRole('alertdialog')).toHaveTextContent('asks for the password')
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Lock screen' }),
    )
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(await screen.findByRole('status')).toHaveTextContent('The laptop screen was turned off.')
  })

  it('keeps the Windows wording on Windows', async () => {
    const conn = new FakeConnection()
    conn.set({ system: { os: 'wsl', power: ['lock'], shells: ['zsh', 'powershell'] } })
    render(<PowerTab conn={conn} />)
    await choose(userEvent.setup(), 'Lock screen')
    expect(screen.getByRole('alertdialog')).toHaveTextContent('The Windows screen locks.')
  })
})
