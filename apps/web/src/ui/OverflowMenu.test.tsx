import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { OverflowMenu } from './OverflowMenu.tsx'

function setup() {
  const first = vi.fn()
  const second = vi.fn()
  render(
    <OverflowMenu
      label="More"
      items={[
        { label: 'First', onSelect: first },
        { label: 'Second', onSelect: second, disabled: true },
      ]}
    />,
  )
  return { first, second, user: userEvent.setup() }
}

describe('the overflow menu', () => {
  it('is closed until the button is tapped, and says so', async () => {
    const { user } = setup()
    const button = screen.getByRole('button', { name: 'More' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu')).toBeNull()
    await user.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('menu', { name: 'More' })).toBeInTheDocument()
    await user.click(button)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('does an action and closes', async () => {
    const { user, first } = setup()
    await user.click(screen.getByRole('button', { name: 'More' }))
    await user.click(screen.getByRole('menuitem', { name: 'First' }))
    expect(first).toHaveBeenCalledOnce()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('shows an action that is not available as disabled', async () => {
    const { user, second } = setup()
    await user.click(screen.getByRole('button', { name: 'More' }))
    expect(screen.getByRole('menuitem', { name: 'Second' })).toBeDisabled()
    expect(second).not.toHaveBeenCalled()
  })

  it('closes on a tap outside and on Escape, and ignores other keys', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'More' }))
    await user.click(screen.getByRole('button', { name: 'Close the menu' }))
    expect(screen.queryByRole('menu')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'More' }))
    await user.keyboard('a')
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
