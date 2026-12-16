import type { SystemInfo } from '@copy-pasta/protocol'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { ConnectionLostError, RequestError } from '../net/connection.ts'
import { PowerTab } from './PowerTab.tsx'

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
  it('has five labelled buttons', () => {
    setup()
    for (const [label] of ACTIONS) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument()
    }
  })

  it.each(ACTIONS)(
    'asks before it does %s and says what will happen',
    async (label, action, effect) => {
      const { conn, user } = setup()
      await user.click(screen.getByRole('button', { name: label }))
      const dialog = screen.getByRole('alertdialog')
      expect(dialog).toHaveTextContent(effect)
      expect(conn.waiting).toEqual([])
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('alertdialog')).toBeNull()
      expect(conn.waiting).toEqual([])
      await user.click(screen.getByRole('button', { name: label }))
      await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: label }))
      expect(conn.last.message).toEqual({ t: 'power', re: 'r1', action })
    },
  )

  it('names the action in the dialog title', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'Hibernate' }))
    expect(screen.getByRole('alertdialog', { name: 'Hibernate the laptop?' })).toBeInTheDocument()
  })

  it('shows the laptop going offline after shut down as expected, not as an error', async () => {
    const { conn, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Shut down' }))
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
    await user.click(screen.getByRole('button', { name: 'Sleep' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Sleep' }))
    await act(async () => conn.last.reject(new ConnectionLostError()))
    expect(await screen.findByRole('status')).toHaveTextContent(
      'The laptop went offline, as expected.',
    )
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('confirms a screen lock plainly', async () => {
    const { conn, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Lock screen' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Lock screen' }),
    )
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(await screen.findByRole('status')).toHaveTextContent('The laptop screen is locked.')
  })

  it('shows a real error for the screen lock when the connection is lost', async () => {
    const { conn, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Lock screen' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Lock screen' }),
    )
    await act(async () => conn.last.reject(new ConnectionLostError()))
    expect(await screen.findByRole('alert')).toHaveTextContent('The laptop is not connected')
  })

  it('shows what the laptop said when it refuses', async () => {
    const { conn, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Restart' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Restart' }),
    )
    await act(async () => conn.last.reject(new RequestError('busy', 'The laptop is busy.')))
    expect(await screen.findByRole('alert')).toHaveTextContent('The laptop is busy.')
  })

  it('disables the buttons while an action is running', async () => {
    const { conn, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Restart' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Restart' }),
    )
    expect(screen.getByRole('button', { name: 'Shut down' })).toBeDisabled()
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(screen.getByRole('button', { name: 'Shut down' })).toBeEnabled()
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

  it('offers only what the laptop can do', () => {
    setupOn(linux)
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Shut down',
      'Sleep',
      'Lock screen',
    ])
  })

  it('shows the buttons that the laptop adds when it tells the phone later', () => {
    const conn = new FakeConnection()
    render(<PowerTab conn={conn} />)
    expect(screen.getAllByRole('button')).toHaveLength(5)
    act(() => conn.set({ system: mac }))
    expect(screen.getAllByRole('button')).toHaveLength(2)
  })

  it('does not call the screen a Windows screen', async () => {
    const { user } = setupOn(linux)
    await user.click(screen.getByRole('button', { name: 'Lock screen' }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent('The laptop screen locks.')
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent('Windows')
  })

  it('tells the truth about locking on a Mac', async () => {
    const { conn, user } = setupOn(mac)
    await user.click(screen.getByRole('button', { name: 'Lock screen' }))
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
    await userEvent.setup().click(screen.getByRole('button', { name: 'Lock screen' }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent('The Windows screen locks.')
  })
})
