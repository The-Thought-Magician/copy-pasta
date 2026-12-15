import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { SettingsPanel } from './SettingsPanel.tsx'

async function setup() {
  const onForget = vi.fn()
  render(<SettingsPanel onForget={onForget} />)
  const user = userEvent.setup()
  await user.click(screen.getByText('Settings'))
  return { onForget, user }
}

describe('SettingsPanel', () => {
  it('warns that the laptop must also run copypasta revoke', async () => {
    const { user } = await setup()
    await user.click(screen.getByRole('button', { name: 'Forget this laptop' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Forget this laptop?' })
    expect(dialog).toHaveTextContent('copypasta revoke')
  })

  it('forgets only after confirmation', async () => {
    const { onForget, user } = await setup()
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
})
