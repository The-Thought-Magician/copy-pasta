import type { Ask } from '@copy-pasta/protocol'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { WaitingBanner, waitingText } from './WaitingBanner.tsx'

const ask = (id: string, label: string | null = 'zsh 1'): Ask => ({
  id,
  tool: 'Bash',
  term: null,
  label,
  at: 1,
  detail: '',
})

describe('WaitingBanner', () => {
  it('names the terminal for one request and opens the sheet on Review', async () => {
    const onReview = vi.fn()
    render(<WaitingBanner asks={[ask('A')]} onReview={onReview} />)
    expect(screen.getByText('Claude needs you in zsh 1')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Review' }))
    expect(onReview).toHaveBeenCalled()
  })

  it('leaves out the terminal when it has no name, and counts several', () => {
    const view = render(<WaitingBanner asks={[ask('A', null)]} onReview={() => {}} />)
    expect(screen.getByText('Claude needs you')).toBeInTheDocument()
    view.rerender(<WaitingBanner asks={[ask('A'), ask('B')]} onReview={() => {}} />)
    expect(screen.getByText('2 requests waiting')).toBeInTheDocument()
  })

  it('is absent when nothing waits or on the Approvals page', () => {
    const view = render(<WaitingBanner asks={[]} onReview={() => {}} />)
    expect(view.container).toBeEmptyDOMElement()
    view.rerender(<WaitingBanner asks={[ask('A')]} view="approvals" onReview={() => {}} />)
    expect(view.container).toBeEmptyDOMElement()
    expect(waitingText(1)).toBe('1 request waiting')
  })
})
