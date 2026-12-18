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

const trigger = () =>
  screen.getByRole('button', { name: /^(Connected|Reconnecting|Offline|Locked|Not )/ })

describe('TopBar', () => {
  it.each([
    ['connected', 'Connected'],
    ['connecting', 'Reconnecting…'],
    ['offline', 'Offline'],
    ['locked', 'Locked'],
    ['identity-failed', 'Not recognised'],
    ['unpaired', 'Not paired'],
  ] as const)('shows %s as "%s"', (status, text) => {
    render(bar({ ...base, status }))
    expect(screen.getByRole('status')).toHaveTextContent(new RegExp(`^${text}$`))
    expect(trigger()).toHaveClass(`state-${status}`)
  })

  it('names the laptop in the switcher and keeps the path out of the word', () => {
    render(bar(base))
    expect(
      screen.getByRole('button', { name: 'Laptop: LAPTOP. Change laptop' }),
    ).toBeInTheDocument()
    expect(trigger()).toHaveAttribute('data-path', 'Relay')
    act(() => setPath('direct'))
    expect(trigger()).toHaveAttribute('data-path', 'Direct')
    expect(screen.getByRole('status')).toHaveTextContent(/^Connected$/)
  })

  it('offers Lock only while connected', async () => {
    const onLock = vi.fn()
    const { rerender } = render(bar(base, onLock))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Lock' }))
    expect(onLock).toHaveBeenCalledOnce()
    rerender(bar({ ...base, status: 'locked' }, onLock))
    expect(screen.queryByRole('button', { name: 'Lock' })).toBeNull()
  })

  it('has no path attribute while not connected', () => {
    setPath('direct')
    render(bar({ ...base, status: 'offline' }))
    expect(trigger()).not.toHaveAttribute('data-path')
  })
})

describe('the connection popover', () => {
  it('opens on a tap with the path, the full laptop name and the status', async () => {
    const user = userEvent.setup()
    setPath('turn')
    const long = { ...base, host: 'A-very-long-laptop-name-that-is-cut-in-the-bar' }
    render(
      <TopBar
        snapshot={long}
        laptops={[{ id: 'a', name: long.host }]}
        selectedId="a"
        onSelect={() => {}}
        onLock={() => {}}
        info={{ battery: { percent: 34, charging: true }, uptime: 90_000 }}
      />,
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    await user.click(trigger())
    const pop = screen.getByRole('dialog', { name: 'Connection details' })
    expect(trigger()).toHaveAttribute('aria-expanded', 'true')
    expect(pop).toHaveTextContent(long.host)
    expect(pop).toHaveTextContent('PathTURN')
    expect(pop).toHaveTextContent('34% · charging · up 1 d')
    expect(pop).not.toHaveAttribute('aria-modal')
    await user.click(trigger())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('leaves out the status when unknown and uses the host when no laptop matches', async () => {
    const user = userEvent.setup()
    render(
      <TopBar snapshot={base} laptops={[]} selectedId="zz" onSelect={() => {}} onLock={() => {}} />,
    )
    await user.click(trigger())
    const pop = screen.getByRole('dialog')
    expect(pop).toHaveTextContent('LaptopLAPTOP')
    expect(pop).not.toHaveTextContent('Status')
  })

  it('closes on Escape and gives the focus back, and on a tap outside, but not inside', async () => {
    const user = userEvent.setup()
    render(bar(base))
    await user.click(trigger())
    await user.click(screen.getByRole('dialog'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await user.keyboard('a')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger()).toHaveFocus()
    await user.click(trigger())
    await user.click(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  describe('when offline', () => {
    afterEach(() => vi.useRealTimers())

    it('says when the laptop was last seen', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(2026, 0, 1, 14, 5))
      const { rerender } = render(bar(base))
      rerender(bar({ ...base, status: 'offline' }))
      await userEvent.setup({ advanceTimers: () => {} }).click(trigger())
      expect(screen.getByRole('dialog')).toHaveTextContent(/Last seen\s*2:05/)
      expect(screen.getByRole('dialog')).not.toHaveTextContent('Path')
    })

    it('says so when it was never seen in this session', async () => {
      render(bar({ ...base, status: 'offline' }))
      await userEvent.setup().click(trigger())
      expect(screen.getByRole('dialog')).toHaveTextContent('Not since this app opened')
    })
  })
})
