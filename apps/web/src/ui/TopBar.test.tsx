import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Snapshot } from '../net/connection.ts'
import { setPath } from '../net/path.ts'
import { TopBar } from './TopBar.tsx'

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

const laptops = [
  { id: 'a', name: 'LAPTOP' },
  { id: 'b', name: 'Other' },
]

function bar(snapshot: Snapshot, onLock = () => {}) {
  return (
    <TopBar
      snapshot={snapshot}
      laptops={laptops}
      selectedId="a"
      onSelect={() => {}}
      onLock={onLock}
    />
  )
}

afterEach(() => setPath('relay'))

describe('TopBar', () => {
  it.each([
    ['connecting', 'Connecting'],
    ['offline', 'Offline'],
    ['locked', 'Locked'],
    ['identity-failed', 'Not recognised'],
    ['unpaired', 'Not paired'],
  ] as const)('shows %s as "%s"', (status, text) => {
    render(bar({ ...base, status }))
    expect(screen.getByRole('status')).toHaveTextContent(new RegExp(`^${text}$`))
    expect(screen.getByRole('status')).toHaveClass(`state-${status}`)
  })

  it('names the laptop in the switcher and the way the phone reaches it', () => {
    render(bar(base))
    expect(
      screen.getByRole('button', { name: 'Laptop: LAPTOP. Change laptop' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/^Relay$/)
    act(() => setPath('direct'))
    expect(screen.getByRole('status')).toHaveTextContent(/^Direct$/)
    expect(screen.getByRole('status')).toHaveClass('state-direct')
    act(() => setPath('turn'))
    expect(screen.getByRole('status')).toHaveTextContent(/^TURN$/)
  })

  it('offers Lock only while connected', async () => {
    const onLock = vi.fn()
    const { rerender } = render(bar(base, onLock))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Lock' }))
    expect(onLock).toHaveBeenCalledOnce()
    rerender(bar({ ...base, status: 'locked' }, onLock))
    expect(screen.queryByRole('button', { name: 'Lock' })).toBeNull()
  })

  it('shows the reaching path only while connected', () => {
    setPath('direct')
    render(bar({ ...base, status: 'offline' }))
    expect(screen.getByRole('status')).toHaveTextContent(/^Offline$/)
  })
})
