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
  features: undefined,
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

  it('shows the battery and uptime on a line of its own, outside the live region', () => {
    const laptop = { battery: { percent: 34, charging: true }, uptime: 2 * 86400 }
    render(<StatusBar snapshot={base} laptop={laptop} onLock={() => {}} />)
    expect(screen.getByText('34% · charging · up 2 d')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/^Connected to LAPTOP$/)
  })

  it('shows only the uptime for a laptop without a battery', () => {
    render(<StatusBar snapshot={base} laptop={{ battery: null, uptime: 7200 }} onLock={() => {}} />)
    expect(screen.getByText('up 2 h')).toBeInTheDocument()
  })

  it('shows nothing extra without a status, or when not connected', () => {
    const laptop = { battery: null, uptime: 7200 }
    const { container, rerender } = render(<StatusBar snapshot={base} onLock={() => {}} />)
    expect(container.querySelector('.laptop-line')).toBeNull()
    rerender(
      <StatusBar snapshot={{ ...base, status: 'locked' }} laptop={laptop} onLock={() => {}} />,
    )
    expect(container.querySelector('.laptop-line')).toBeNull()
  })
})
