import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { MoreTab } from './MoreTab.tsx'

const props = { connected: true, onAdd: () => {}, onForget: () => {} }

describe('MoreTab', () => {
  it('puts what the approvals feature gives it above everything else', () => {
    render(
      <MoreTab
        conn={new FakeConnection()}
        approvals={<p>Approvals · 2 waiting</p>}
        onDevices={() => {}}
        {...props}
      />,
    )
    const first = document.querySelector('.tab')?.firstElementChild
    expect(first).toHaveTextContent('Approvals · 2 waiting')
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
