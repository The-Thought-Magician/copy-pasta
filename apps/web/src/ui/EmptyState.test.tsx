import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { EmptyState } from './EmptyState.tsx'

describe('EmptyState', () => {
  it('shows a title, why, and the next step', () => {
    render(<EmptyState title="Nothing here" text="Because." next="Do this." />)
    expect(screen.getByText('Nothing here')).toHaveClass('empty-title')
    expect(screen.getByText('Because.')).toBeInTheDocument()
    expect(screen.getByText('Do this.')).toBeInTheDocument()
  })

  it('leaves out what it was not given', () => {
    const { container } = render(<EmptyState title="Only a title" />)
    expect(container.querySelectorAll('p')).toHaveLength(1)
  })
})
