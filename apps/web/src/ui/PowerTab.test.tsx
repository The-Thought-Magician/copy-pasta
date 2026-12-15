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
