import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { setPath } from '../net/path.ts'
import { PathBadge } from './PathBadge.tsx'

afterEach(() => setPath('relay'))

describe('PathBadge', () => {
  it('names the path and follows it', () => {
    render(<PathBadge />)
    expect(screen.getByText('Relay')).toBeInTheDocument()
    act(() => setPath('direct'))
    expect(screen.getByText('Direct')).toHaveClass('path-direct')
    act(() => setPath('turn'))
    expect(screen.getByText('TURN')).toBeInTheDocument()
  })
})
