import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Snapshot } from '../net/connection.ts'
import { StatePanel } from './StatePanel.tsx'

const base: Snapshot = {
  status: 'locked',
  host: 'LAPTOP',
  terms: [],
  epoch: 0,
  unlocking: false,
  problem: undefined,
  system: undefined,
  features: undefined,
}

describe('StatePanel', () => {
  it('shows nothing while connected', () => {
    const { container } = render(
      <StatePanel
        snapshot={{ ...base, status: 'connected' }}
        onUnlock={() => {}}
        onRetry={() => {}}
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('has one Unlock button, pressed by the user', async () => {
    const onUnlock = vi.fn()
    render(<StatePanel snapshot={base} onUnlock={onUnlock} onRetry={() => {}} />)
    expect(onUnlock).not.toHaveBeenCalled()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Unlock' }))
    expect(onUnlock).toHaveBeenCalledOnce()
  })

  it('disables Unlock while the passkey prompt is open', () => {
    render(
      <StatePanel snapshot={{ ...base, unlocking: true }} onUnlock={() => {}} onRetry={() => {}} />,
    )
    expect(screen.getByRole('button', { name: 'Unlocking' })).toBeDisabled()
  })

  it.each([
    [{ kind: 'cancelled', message: '' }, 'Unlock was cancelled. Tap Unlock to try again.'],
    [
      { kind: 'unsupported', message: '' },
      'This browser cannot use passkeys. Open copy-pasta from the home screen.',
    ],
    [{ kind: 'failed', message: '' }, 'The passkey did not work. Tap Unlock to try again.'],
    [{ kind: 'agent', message: 'Not allowed' }, 'The laptop said: Not allowed'],
  ] as const)('explains %j', (problem, text) => {
    render(<StatePanel snapshot={{ ...base, problem }} onUnlock={() => {}} onRetry={() => {}} />)
    expect(screen.getByRole('alert')).toHaveTextContent(text)
  })

  it('explains that it is connecting', () => {
    render(
      <StatePanel
        snapshot={{ ...base, status: 'connecting' }}
        onUnlock={() => {}}
        onRetry={() => {}}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Connecting' })).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('explains that the laptop is offline and offers Try now', async () => {
    const onRetry = vi.fn()
    render(
      <StatePanel
        snapshot={{ ...base, status: 'offline' }}
        onUnlock={() => {}}
        onRetry={onRetry}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Laptop offline' })).toBeInTheDocument()
    expect(screen.getByText(/or the copy-pasta agent is not running/)).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try now' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('stops and says plainly when the laptop is not the paired one', () => {
    render(
      <StatePanel
        snapshot={{ ...base, status: 'identity-failed' }}
        onUnlock={() => {}}
        onRetry={() => {}}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Laptop not recognised' })).toBeInTheDocument()
    expect(screen.getByText(/did not prove it is the one you paired/)).toBeInTheDocument()
    expect(screen.getByText(/forget this laptop/i)).toBeInTheDocument()
  })

  it('says the laptop no longer accepts this phone, and offers Try again', async () => {
    const onRetry = vi.fn()
    render(
      <StatePanel
        snapshot={{ ...base, status: 'unpaired' }}
        onUnlock={() => {}}
        onRetry={onRetry}
      />,
    )
    expect(
      screen.getByRole('heading', { name: 'This laptop no longer accepts this phone' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/Forget this laptop below and pair again/)).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })
})
