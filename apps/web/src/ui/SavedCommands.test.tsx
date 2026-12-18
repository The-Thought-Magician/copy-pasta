import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { MAX_COMMAND_CHARS, MAX_COMMANDS, type SavedCommand } from '../storage.ts'
import { SavedCommands } from './SavedCommands.tsx'

const list = (...texts: string[]): SavedCommand[] =>
  texts.map((text, i) => ({ id: `c${i}`, text, enter: i === 0 }))

type HostProps = {
  initial: SavedCommand[]
  changes: SavedCommand[][]
  onUse(command: SavedCommand): void
  onClose(): void
  problem: string | undefined
}

function Host({ initial, changes, onUse, onClose, problem }: HostProps) {
  const [commands, setCommands] = useState(initial)
  return (
    <SavedCommands
      commands={commands}
      onChange={(next) => {
        changes.push(next)
        setCommands(next)
      }}
      onUse={onUse}
      onClose={onClose}
      problem={problem}
    />
  )
}

function setup(initial: SavedCommand[], problem?: string) {
  const changes: SavedCommand[][] = []
  const onUse = vi.fn()
  const onClose = vi.fn()
  render(
    <Host initial={initial} changes={changes} onUse={onUse} onClose={onClose} problem={problem} />,
  )
  return { changes, onUse, onClose, user: userEvent.setup() }
}

describe('SavedCommands', () => {
  it('says when there are none, and a problem from saving', () => {
    setup([], 'Could not save')
    expect(screen.getByText('No saved commands yet.')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save')
  })

  it('taps a command to use it, and marks the ones that press Enter', async () => {
    const s = setup(list('git status', 'ls'))
    await s.user.click(screen.getByRole('button', { name: 'Type git status' }))
    expect(s.onUse).toHaveBeenCalledWith({ id: 'c0', text: 'git status', enter: true })
    expect(screen.getAllByText('↵')).toHaveLength(1)
  })

  it('adds a command, with or without Enter', async () => {
    const s = setup([])
    await s.user.click(screen.getByRole('button', { name: 'Add a command' }))
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await s.user.type(screen.getByLabelText('Command'), '  ')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await s.user.type(screen.getByLabelText('Command'), 'npm test')
    await s.user.click(screen.getByLabelText('Press Enter after typing it'))
    await s.user.click(screen.getByRole('button', { name: 'Save' }))
    expect(s.changes.at(-1)).toMatchObject([{ text: '  npm test', enter: true }])
    expect(screen.getByRole('heading', { name: 'Commands' })).toBeInTheDocument()
  })

  it('edits a command in place', async () => {
    const s = setup(list('a', 'b'))
    await s.user.click(screen.getByRole('button', { name: 'Edit b' }))
    expect(screen.getByRole('heading', { name: 'Edit command' })).toBeInTheDocument()
    await s.user.clear(screen.getByLabelText('Command'))
    await s.user.type(screen.getByLabelText('Command'), 'c')
    await s.user.click(screen.getByRole('button', { name: 'Save' }))
    expect(s.changes.at(-1)?.map((c) => c.text)).toEqual(['a', 'c'])
    expect(s.changes.at(-1)?.[1]?.id).toBe('c1')
  })

  it('cancels an edit without changing anything', async () => {
    const s = setup(list('a'))
    await s.user.click(screen.getByRole('button', { name: 'Edit a' }))
    await s.user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(s.changes).toHaveLength(0)
  })

  it('deletes a command', async () => {
    const s = setup(list('a', 'b'))
    await s.user.click(screen.getByRole('button', { name: 'Edit a' }))
    await s.user.click(screen.getByRole('button', { name: 'Delete' }))
    expect(s.changes.at(-1)?.map((c) => c.text)).toEqual(['b'])
  })

  it('moves a command up or down, and disables the ends', async () => {
    const s = setup(list('a', 'b', 'c'))
    await s.user.click(screen.getByRole('button', { name: 'Edit a' }))
    expect(screen.getByRole('button', { name: 'Move up' })).toBeDisabled()
    await s.user.click(screen.getByRole('button', { name: 'Move down' }))
    expect(s.changes.at(-1)?.map((c) => c.text)).toEqual(['b', 'a', 'c'])
    await s.user.click(screen.getByRole('button', { name: 'Move down' }))
    expect(screen.getByRole('button', { name: 'Move down' })).toBeDisabled()
    await s.user.click(screen.getByRole('button', { name: 'Move up' }))
    expect(s.changes.at(-1)?.map((c) => c.text)).toEqual(['b', 'a', 'c'])
  })

  it('limits one command to 1000 characters', async () => {
    const s = setup([])
    await s.user.click(screen.getByRole('button', { name: 'Add a command' }))
    const box = screen.getByLabelText('Command')
    expect(box).toHaveAttribute('maxlength', String(MAX_COMMAND_CHARS))
    fireEvent.change(box, { target: { value: 'x'.repeat(MAX_COMMAND_CHARS + 1) } })
    await s.user.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('alert')).toHaveTextContent('1000 characters')
    expect(s.changes).toHaveLength(0)
    fireEvent.change(box, { target: { value: 'x'.repeat(MAX_COMMAND_CHARS) } })
    await s.user.click(screen.getByRole('button', { name: 'Save' }))
    expect(s.changes).toHaveLength(1)
  })

  it('limits the list to 50 commands', () => {
    setup(list(...Array.from({ length: MAX_COMMANDS }, (_, i) => `c${i}`)))
    expect(screen.getByRole('button', { name: 'Add a command' })).toBeDisabled()
    expect(screen.getByText('The limit is 50 commands.')).toBeInTheDocument()
  })

  it('closes on Close, on the backdrop and on Escape only', async () => {
    const s = setup(list('a'))
    await s.user.keyboard('x')
    expect(s.onClose).not.toHaveBeenCalled()
    await s.user.keyboard('{Escape}')
    const [backdrop, close] = screen.getAllByRole('button', { name: 'Close' }) as HTMLElement[]
    await s.user.click(close as HTMLElement)
    await s.user.click(backdrop as HTMLElement)
    expect(s.onClose).toHaveBeenCalledTimes(3)
  })
})
