import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { TabBar } from './TabBar.tsx'

const TABS = [
  ['clipboard', 'Clipboard'],
  ['files', 'Files'],
  ['terminal', 'Terminal'],
  ['screen', 'Screen'],
  ['more', 'More'],
] as const

describe('TabBar', () => {
  it('lists the tabs, each with an icon, and marks the current one', () => {
    const { container } = render(<TabBar tabs={TABS} current="files" onSelect={() => {}} />)
    expect(screen.getByRole('tablist', { name: 'Sections' })).toBeInTheDocument()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(
      TABS.map(([, label]) => label),
    )
    expect(container.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(5)
    expect(screen.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'More' })).toHaveAttribute('aria-selected', 'false')
    expect(screen.getByRole('tab', { name: 'More' })).toHaveAttribute('aria-controls', 'panel-more')
  })

  it('tells which tab was tapped', async () => {
    const onSelect = vi.fn()
    render(<TabBar tabs={TABS} current="files" onSelect={onSelect} />)
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Terminal' }))
    expect(onSelect).toHaveBeenCalledWith('terminal')
  })

  it('shows a red count on a tab, and says it in the tab name', () => {
    const badges = { more: { count: 2, label: '2 requests waiting' } }
    render(<TabBar tabs={TABS} current="files" onSelect={() => {}} badges={badges} />)
    const more = screen.getByRole('tab', { name: 'More, 2 requests waiting' })
    expect(more.querySelector('.tabbar-badge')).toHaveTextContent('2')
    expect(screen.getByRole('tab', { name: 'Files' })).toBeInTheDocument()
  })
})
