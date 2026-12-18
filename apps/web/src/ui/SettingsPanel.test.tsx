import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { SettingsPanel } from './SettingsPanel.tsx'

async function setup() {
  const onForget = vi.fn()
  const onAdd = vi.fn()
  render(<SettingsPanel onForget={onForget} onAdd={onAdd} />)
  const user = userEvent.setup()
  await user.click(screen.getByText('Settings'))
  return { onForget, onAdd, user }
}

describe('SettingsPanel devices entry', () => {
  it('has no Devices button unless the phone is given a way to open it', async () => {
    await setup()
    expect(screen.queryByRole('button', { name: 'Devices and activity' })).toBeNull()
  })

  it('opens the devices screen', async () => {
    const onDevices = vi.fn()
    render(<SettingsPanel onForget={vi.fn()} onAdd={vi.fn()} onDevices={onDevices} />)
    const user = userEvent.setup()
    await user.click(screen.getByText('Settings'))
    await user.click(screen.getByRole('button', { name: 'Devices and activity' }))
    expect(onDevices).toHaveBeenCalledOnce()
  })
})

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

  it('adds a laptop, and says it must use this same address', async () => {
    const { onAdd, user } = await setup()
    expect(screen.getByText(/same copy-pasta address/)).toHaveTextContent(
      'another copy-pasta deployment',
    )
    await user.click(screen.getByRole('button', { name: 'Add a laptop' }))
    expect(onAdd).toHaveBeenCalledOnce()
  })
})
