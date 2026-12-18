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

function bar(snapshot: Snapshot, onLock = () => {}, selectedId = 'a') {
  return (
    <TopBar
      snapshot={snapshot}
      laptops={laptops}
      selectedId={selectedId}
      onSelect={() => {}}
      onLock={onLock}
    />
  )
}

const state = () => document.querySelector('.topbar-state') as HTMLElement

afterEach(() => setPath('relay'))

describe('TopBar', () => {
  it.each([
    ['connecting', 'Reconnecting…'],
    ['offline', 'Offline'],
    ['locked', 'Locked'],
    ['identity-failed', 'Not recognised'],
    ['unpaired', 'Not paired'],
  ] as const)('shows %s as "%s"', (status, text) => {
    render(bar({ ...base, status }))
    expect(state()).toHaveTextContent(new RegExp(`^${text}$`))
    expect(state()).toHaveClass(`state-${status}`)
    expect(state()).not.toHaveAttribute('data-path')
  })

  it('says Connected, and names the path in the details', async () => {
    const user = userEvent.setup()
    render(bar(base))
    expect(
      screen.getByRole('button', { name: 'Laptop: LAPTOP. Change laptop' }),
    ).toBeInTheDocument()
    expect(state()).toHaveTextContent(/^Connected$/)
    expect(state()).toHaveAttribute('data-path', 'relay')
    await user.click(state())
    const details = screen.getByRole('dialog', { name: 'Connection details' })
    expect(details).toHaveTextContent('Path: Relay')
    expect(details).toHaveTextContent('Laptop: LAPTOP')
    act(() => setPath('direct'))
    expect(state()).toHaveClass('state-direct')
    expect(state()).toHaveAttribute('data-path', 'direct')
    expect(details).toHaveTextContent('Path: Direct')
    expect(details).toHaveTextContent('Straight between')
    act(() => setPath('turn'))
    expect(details).toHaveTextContent('Path: TURN')
  })

  it('explains a state that is not connected', async () => {
    render(bar({ ...base, status: 'offline' }))
    await userEvent.setup().click(state())
    const details = screen.getByRole('dialog', { name: 'Connection details' })
    expect(details).toHaveTextContent('Check that it is on')
    expect(details).not.toHaveTextContent('Path:')
  })

  it('opens and closes the details by tap, Escape and a tap elsewhere', async () => {
    const user = userEvent.setup()
    render(
      <>
        <p>Elsewhere</p>
        {bar(base)}
      </>,
    )
    expect(state()).toHaveAttribute('aria-expanded', 'false')
    await user.click(state())
    expect(state()).toHaveAttribute('aria-expanded', 'true')
    await user.click(state())
    expect(screen.queryByRole('dialog')).toBeNull()
    await user.click(state())
    await user.keyboard('a')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    await user.click(state())
    await user.click(screen.getByRole('dialog'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await user.click(screen.getByText('Elsewhere'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('leaves out the laptop name when the selected laptop is not listed', async () => {
    render(bar(base, () => {}, 'missing'))
    await userEvent.setup().click(state())
    expect(screen.getByRole('dialog')).not.toHaveTextContent('Laptop:')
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
    expect(state()).toHaveTextContent(/^Offline$/)
  })
})
