import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { LaptopSwitcher } from './LaptopSwitcher.tsx'

const laptops = [
  { id: 'a', name: 'LAPTOP-ONE' },
  { id: 'b', name: 'LAPTOP-TWO' },
]

function setup(selectedId = 'a') {
  const onSelect = vi.fn()
  render(<LaptopSwitcher laptops={laptops} selectedId={selectedId} onSelect={onSelect} />)
  return { onSelect, user: userEvent.setup() }
}

describe('LaptopSwitcher', () => {
  it('shows the selected laptop and hides the list until opened', async () => {
    const { user } = setup()
    const button = screen.getByRole('button', { name: /Change laptop/ })
    expect(button).toHaveTextContent('LAPTOP-ONE')
    expect(screen.queryByRole('list', { name: 'Laptops' })).toBeNull()
    await user.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'LAPTOP-ONE' })).toHaveAttribute(
      'aria-current',
      'true',
    )
  })

  it('selects another laptop and closes', async () => {
    const { onSelect, user } = setup()
    await user.click(screen.getByRole('button', { name: /Change laptop/ }))
    await user.click(screen.getByRole('button', { name: 'LAPTOP-TWO' }))
    expect(onSelect).toHaveBeenCalledWith('b')
    expect(screen.queryByRole('list', { name: 'Laptops' })).toBeNull()
  })

  it('does not reconnect when the current laptop is chosen again', async () => {
    const { onSelect, user } = setup()
    await user.click(screen.getByRole('button', { name: /Change laptop/ }))
    await user.click(screen.getByRole('button', { name: 'LAPTOP-ONE' }))
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('closes on Escape and on the button again, and ignores other keys', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: /Change laptop/ }))
    await user.keyboard('a')
    expect(screen.getByRole('list', { name: 'Laptops' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('list', { name: 'Laptops' })).toBeNull()
    await user.click(screen.getByRole('button', { name: /Change laptop/ }))
    await user.click(screen.getByRole('button', { name: /Change laptop/ }))
    expect(screen.queryByRole('list', { name: 'Laptops' })).toBeNull()
  })

  it('copes with a selected id that is not in the list', () => {
    setup('zzz')
    expect(screen.getByRole('button', { name: /Change laptop/ })).toBeInTheDocument()
  })
})
