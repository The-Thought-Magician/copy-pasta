import type { Ask } from '@copy-pasta/protocol'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { MoreTab } from './MoreTab.tsx'

const props = { connected: true, onAdd: () => {}, onForget: () => {} }

const ask: Ask = {
  id: 'AAAAAAAAAAAAAAAAAAAAAA',
  tool: 'Bash',
  term: null,
  label: null,
  at: 1,
  detail: '',
}

function approvals(all: Ask[], onOpenTerminal = () => {}) {
  return {
    features: ['approve'],
    onOpenTerminal,
    asks: {
      all,
      shown: all,
      pinnedChoice: undefined,
      notice: undefined,
      setNotice: () => {},
      later: () => {},
      review: () => {},
      open: () => {},
    },
  }
}

describe('MoreTab', () => {
  it('puts Approvals first, with how many wait, and opens the page', async () => {
    const onView = vi.fn()
    render(
      <MoreTab
        conn={new FakeConnection()}
        approvals={approvals([ask, { ...ask, id: 'B' }])}
        onView={onView}
        onDevices={() => {}}
        {...props}
      />,
    )
    const first = document.querySelector('.tab')?.firstElementChild
    expect(first).toHaveTextContent('Approvals · 2 waiting')
    expect(onView).toHaveBeenLastCalledWith(undefined)
    await userEvent.click(screen.getByRole('button', { name: /Approvals/ }))
    expect(onView).toHaveBeenLastCalledWith('approvals')
    expect(screen.queryByRole('button', { name: 'Devices and activity' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '‹ More' }))
    expect(onView).toHaveBeenLastCalledWith(undefined)
    expect(screen.getByRole('button', { name: 'Devices and activity' })).toBeInTheDocument()
  })

  it('has no Approvals row when the laptop cannot ask, and closes the page on a lost connection', async () => {
    const view = render(<MoreTab conn={new FakeConnection()} {...props} />)
    expect(screen.queryByRole('button', { name: /Approvals/ })).toBeNull()
    view.rerender(<MoreTab conn={new FakeConnection()} approvals={approvals([])} {...props} />)
    expect(screen.getByRole('button', { name: 'Approvals' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Approvals' }))
    view.rerender(
      <MoreTab
        conn={new FakeConnection()}
        approvals={approvals([])}
        {...props}
        connected={false}
      />,
    )
    expect(screen.queryByRole('button', { name: '‹ More' })).toBeNull()
  })

  it('closes the page when a terminal is opened from it', async () => {
    const open = vi.fn()
    const conn = new FakeConnection()
    const model = { ...approvals([], open), features: ['approve', 'approve.sessions'] }
    render(<MoreTab conn={conn} approvals={model} {...props} />)
    await userEvent.click(screen.getByRole('button', { name: 'Approvals' }))
    await act(async () =>
      conn.last.resolve({
        t: 'claude.list',
        re: 'r1',
        sessions: [{ terminal: 'AAAAAAAAAAAAAAAAAAAAAA', label: 'zsh 1', state: 'done', since: 1 }],
      }),
    )
    await userEvent.click(screen.getByRole('button', { name: /zsh 1/ }))
    expect(open).toHaveBeenCalledWith('AAAAAAAAAAAAAAAAAAAAAA')
    expect(screen.queryByRole('button', { name: '‹ More' })).toBeNull()
  })

  it('groups this laptop, power and laptops, with the power action in a sheet', () => {
    render(<MoreTab conn={new FakeConnection()} onDevices={() => {}} {...props} />)
    expect(screen.getByRole('button', { name: 'Devices and activity' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Power…' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Forget this laptop' })).toBeInTheDocument()
  })

  it('leaves out Laptops while the laptop is not connected', () => {
    render(<MoreTab conn={new FakeConnection()} {...props} connected={false} />)
    expect(screen.queryByRole('button', { name: 'Forget this laptop' })).toBeNull()
  })
})
