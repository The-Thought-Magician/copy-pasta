import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ConfirmDialog } from './ConfirmDialog.tsx'

function setup() {
  const onConfirm = vi.fn()
  const onCancel = vi.fn()
  render(
    <ConfirmDialog
      title="Shut down the laptop?"
      confirmLabel="Shut down"
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      It turns off and must be woken by hand.
    </ConfirmDialog>,
  )
  return { onConfirm, onCancel, user: userEvent.setup() }
}

describe('ConfirmDialog', () => {
  it('names the action and its effect', () => {
    setup()
    const dialog = screen.getByRole('alertdialog', { name: 'Shut down the laptop?' })
    expect(dialog).toHaveAccessibleDescription('It turns off and must be woken by hand.')
  })

  it('puts focus on the safe choice', () => {
    setup()
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
  })

  it('confirms only when asked', async () => {
    const { onConfirm, onCancel, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Shut down' }))
    expect(onConfirm).toHaveBeenCalledOnce()
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('cancels from the button, the Escape key and the backdrop', async () => {
    const { onConfirm, onCancel, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Close dialog' }))
    expect(onCancel).toHaveBeenCalledTimes(3)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('does not cancel when the click lands inside the dialog', async () => {
    const { onCancel, user } = setup()
    await user.click(screen.getByText('It turns off and must be woken by hand.'))
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('ignores other keys', async () => {
    const { onCancel, user } = setup()
    await user.keyboard('a')
    expect(onCancel).not.toHaveBeenCalled()
  })
})
