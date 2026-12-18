import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { LaptopsSection } from './LaptopsSection.tsx'

function setup() {
  const onForget = vi.fn()
  const onAdd = vi.fn()
  render(<LaptopsSection onForget={onForget} onAdd={onAdd} />)
  return { onForget, onAdd, user: userEvent.setup() }
}

describe('LaptopsSection', () => {
  it('warns that the laptop must also run copypasta revoke', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'Forget this laptop' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Forget this laptop?' })
    expect(dialog).toHaveTextContent('copypasta revoke')
  })

  it('forgets only after confirmation', async () => {
    const { onForget, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Forget this laptop' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onForget).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Forget this laptop' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Forget' }),
    )
    expect(onForget).toHaveBeenCalledOnce()
  })

  it('adds a laptop, and says it must use this same address', async () => {
    const { onAdd, user } = setup()
    expect(screen.getByText(/Only laptops on this copy-pasta address can be added\./)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Add a laptop' }))
    expect(onAdd).toHaveBeenCalledOnce()
  })
})
