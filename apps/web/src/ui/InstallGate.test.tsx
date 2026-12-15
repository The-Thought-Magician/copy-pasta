import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { InstallGate } from './InstallGate.tsx'

describe('InstallGate', () => {
  it('explains the iPhone steps and why', () => {
    render(<InstallGate platform="ios" onContinue={() => {}} />)
    expect(
      screen.getByRole('heading', { name: 'Add copy-pasta to your home screen' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/Share/)).toBeInTheDocument()
    expect(screen.getByText(/Add to Home Screen/)).toBeInTheDocument()
    expect(screen.getByText(/not shared with Safari/)).toBeInTheDocument()
  })

  it('explains the Android steps', () => {
    render(<InstallGate platform="android" onContinue={() => {}} />)
    expect(screen.getByText(/Install app/)).toBeInTheDocument()
  })

  it('gives a general hint for other browsers', () => {
    render(<InstallGate platform="other" onContinue={() => {}} />)
    expect(screen.getByText(/browser menu/)).toBeInTheDocument()
  })

  it('lets the user continue in the browser', async () => {
    const onContinue = vi.fn()
    render(<InstallGate platform="ios" onContinue={onContinue} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Continue in the browser' }))
    expect(onContinue).toHaveBeenCalledOnce()
  })
})
