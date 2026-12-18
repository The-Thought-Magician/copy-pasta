import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Snapshot } from '../net/connection.ts'
import { StatusBar } from './StatusBar.tsx'

const base: Snapshot = {
  status: 'connected',
  host: 'LAPTOP',
  terms: [],
  epoch: 1,
  unlocking: false,
  problem: undefined,
  system: undefined,
  termText: false,
}

describe('StatusBar', () => {
  it.each([
    ['connecting', 'Connecting'],
    ['offline', 'Laptop offline'],
    ['locked', 'Locked'],
    ['connected', 'Connected to LAPTOP'],
    ['identity-failed', 'Laptop not recognised'],
    ['unpaired', 'Not paired'],
  ] as const)('shows %s as "%s"', (status, text) => {
    render(<StatusBar snapshot={{ ...base, status }} onLock={() => {}} />)
    expect(screen.getByRole('status')).toHaveTextContent(text)
  })

  it('leaves out the host name when there is none', () => {
    render(<StatusBar snapshot={{ ...base, host: '' }} onLock={() => {}} />)
    expect(screen.getByRole('status')).toHaveTextContent(/^Connected$/)
  })

  it('offers Lock only while connected', async () => {
    const onLock = vi.fn()
    const { rerender } = render(<StatusBar snapshot={base} onLock={onLock} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Lock' }))
    expect(onLock).toHaveBeenCalledOnce()
    rerender(<StatusBar snapshot={{ ...base, status: 'locked' }} onLock={onLock} />)
    expect(screen.queryByRole('button', { name: 'Lock' })).toBeNull()
  })
})
