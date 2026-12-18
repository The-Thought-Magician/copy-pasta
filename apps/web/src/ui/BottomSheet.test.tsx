import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { BottomSheet } from './BottomSheet.tsx'

function OpenPage() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      {open && (
        <BottomSheet title="T" onClose={() => setOpen(false)}>
          <button type="button">One</button>
        </BottomSheet>
      )}
    </>
  )
}

function RerenderPage() {
  const [n, setN] = useState(0)
  return (
    <BottomSheet title="T" onClose={() => setN(n + 1)}>
      <button type="button">One</button>
      <button type="button">Two</button>
    </BottomSheet>
  )
}

describe('BottomSheet', () => {
  it('is a modal dialog named by its title', () => {
    render(
      <BottomSheet title="Power — LAPTOP" onClose={() => {}}>
        <button type="button">One</button>
      </BottomSheet>,
    )
    const dialog = screen.getByRole('dialog', { name: 'Power — LAPTOP' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
  })

  it('puts focus on its first control and gives it back when it closes', async () => {
    render(<OpenPage />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Open' }))
    expect(screen.getByRole('button', { name: 'One' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus()
  })

  it('does not move focus again when its parent renders again', async () => {
    render(<RerenderPage />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Two' }))
    expect(screen.getByRole('button', { name: 'Two' })).toHaveFocus()
  })

  it('closes on Escape and on a tap on the scrim', async () => {
    const onClose = vi.fn()
    render(
      <BottomSheet title="T" onClose={onClose}>
        <button type="button">One</button>
      </BottomSheet>,
    )
    const user = userEvent.setup()
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('keeps Tab and Shift+Tab inside the sheet', async () => {
    render(
      <>
        <button type="button">Outside</button>
        <BottomSheet title="T" onClose={() => {}}>
          <button type="button">One</button>
          <button type="button">Two</button>
        </BottomSheet>
      </>,
    )
    const user = userEvent.setup()
    expect(screen.getByRole('button', { name: 'One' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Two' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'One' })).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: 'Two' })).toHaveFocus()
  })

  it('pulls focus back in when it was outside', async () => {
    render(
      <>
        <button type="button">Outside</button>
        <BottomSheet title="T" onClose={() => {}}>
          <button type="button">One</button>
        </BottomSheet>
      </>,
    )
    screen.getByRole('button', { name: 'Outside' }).focus()
    const user = userEvent.setup()
    await user.tab()
    expect(screen.getByRole('button', { name: 'One' })).toHaveFocus()
    screen.getByRole('button', { name: 'Outside' }).focus()
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: 'One' })).toHaveFocus()
  })

  it('holds focus on the sheet itself when it has nothing to focus, and ignores other keys', async () => {
    render(
      <BottomSheet title="T" onClose={() => {}}>
        <p>Nothing to press</p>
      </BottomSheet>,
    )
    const user = userEvent.setup()
    expect(screen.getByRole('dialog')).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('dialog')).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByRole('dialog')).toHaveFocus()
    await user.keyboard('a')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('closes quietly when what had focus before it cannot take focus back', () => {
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    icon.setAttribute('tabindex', '0')
    document.body.append(icon)
    icon.focus()
    const { unmount } = render(
      <BottomSheet title="T" onClose={() => {}}>
        <button type="button">One</button>
      </BottomSheet>,
    )
    unmount()
    expect(document.body).toBeInTheDocument()
  })
})
