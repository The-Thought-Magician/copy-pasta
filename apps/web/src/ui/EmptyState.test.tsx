import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { EmptyState } from './EmptyState.tsx'

describe('EmptyState', () => {
  it('shows the reason, the next step and the action', () => {
    render(
      <EmptyState why="Nothing here." next="Do this.">
        <button type="button">Go</button>
      </EmptyState>,
    )
    expect(screen.getByText('Nothing here.')).toHaveClass('empty-why')
    expect(screen.getByText('Do this.')).toHaveClass('empty-next')
    expect(screen.getByRole('button', { name: 'Go' })).toBeInTheDocument()
  })

  it('leaves out the next step when there is none', () => {
    const { container } = render(<EmptyState why="Nothing here." />)
    expect(container.querySelector('.empty-next')).toBeNull()
  })
})
