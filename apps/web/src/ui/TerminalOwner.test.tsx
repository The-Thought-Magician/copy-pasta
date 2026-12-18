import { randomId } from '@copy-pasta/protocol'
import { act, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { FakeViewport, fakeTerminals } from '../../test/fake-terminal.ts'
import { ConnectionLostError } from '../net/connection.ts'
import { TerminalTab } from './TerminalTab.tsx'

const ONE = randomId()
const TWO = randomId()

function setup(features: string[] | undefined = ['term.owner'], status = 'connected' as const) {
  const conn = new FakeConnection()
  conn.snapshot = {
    ...conn.snapshot,
    status,
    terms: [
      { id: ONE, shell: 'zsh' },
      { id: TWO, shell: 'zsh' },
    ],
    features,
  }
  const view = render(
    <TerminalTab
      conn={conn}
      createTerminal={fakeTerminals().create}
      viewport={new FakeViewport()}
      clipboard={{ readText: vi.fn(async () => ''), writeText: vi.fn(async () => {}) }}
      commands={{ load: async () => [], save: async () => {} }}
      visible
    />,
  )
  return { conn, view }
}

describe('who opened a terminal', () => {
  it('asks only when the laptop lists term.owner', () => {
    const { conn } = setup(['status'])
    expect(conn.waiting).toHaveLength(0)
    expect(screen.queryByText(/opened by/)).toBeNull()
  })

  it('asks nothing while locked', () => {
    const { conn } = setup(['term.owner'], 'locked' as never)
    expect(conn.waiting).toHaveLength(0)
  })

  it('shows nothing until the laptop answers, then the opener or unknown', async () => {
    const { conn } = setup()
    expect(conn.last.message).toEqual({ t: 'term.who', re: 'r1' })
    expect(screen.queryByText(/opened by/)).toBeNull()
    await act(async () =>
      conn.last.resolve({
        t: 'term.owners',
        re: 'r1',
        owners: [
          { id: ONE, by: 'My Pixel' },
          { id: TWO, by: null },
        ],
      }),
    )
    expect(screen.getByText('zsh 1 · opened by My Pixel')).toBeInTheDocument()
    expect(screen.getByText('zsh 2 · opened by unknown')).toBeInTheDocument()
  })

  it('says unknown for a terminal the answer does not list', async () => {
    const { conn } = setup()
    await act(async () => conn.last.resolve({ t: 'term.owners', re: 'r1', owners: [] }))
    expect(screen.getByText('zsh 1 · opened by unknown')).toBeInTheDocument()
  })

  it('asks again when the laptop sends a new list of terminals', async () => {
    const { conn } = setup()
    await act(async () => conn.last.resolve({ t: 'term.owners', re: 'r1', owners: [] }))
    act(() => conn.set({ terms: [{ id: ONE, shell: 'zsh' }] }))
    expect(conn.waiting).toHaveLength(2)
  })

  it('keeps the list as it was when the laptop does not answer, and asks no more without terminals', async () => {
    const { conn } = setup()
    await act(async () => conn.last.reject(new ConnectionLostError()))
    expect(screen.queryByText(/opened by/)).toBeNull()
    act(() => conn.set({ terms: [] }))
    expect(conn.waiting).toHaveLength(1)
  })

  it('ignores an answer of the wrong kind or after the tab is gone', async () => {
    const { conn, view } = setup()
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(screen.queryByText(/opened by/)).toBeNull()
    act(() => conn.set({ terms: [{ id: ONE, shell: 'zsh' }] }))
    view.unmount()
    await act(async () => conn.last.resolve({ t: 'term.owners', re: 'r2', owners: [] }))
  })
})
