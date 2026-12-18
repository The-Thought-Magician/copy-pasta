import { describe, expect, it } from 'vitest'
import { FakeTimers } from '../test/fakes.ts'
import { createApprovals } from './approvals.ts'
import { memoryHistoryStore, memoryRuleStore } from './approvestore.ts'

const A = 'AAAAAAAAAAAAAAAAAAAAAA'
const B = 'BBBBBBBBBBBBBBBBBBBBBB'

function make(rules: string[] = [], failHistory = false) {
  const timers = new FakeTimers()
  const live = [{ id: A }, { id: B }]
  const lines: string[] = []
  const history = memoryHistoryStore()
  let n = 0
  const approvals = createApprovals({
    rules: memoryRuleStore(rules),
    history: failHistory
      ? {
          list: () => [],
          add: async () => {
            throw new Error('disk full')
          },
        }
      : history,
    terminals: { list: () => live },
    fs: { home: '/home/me', realpath: (path) => path },
    timers,
    newId: () => `id${++n}`,
    log: (event, fields) => void lines.push(`${event} ${JSON.stringify(fields)}`),
  })
  return { approvals, live, lines, history }
}

const ask = (term: string | null, tool = 'Bash') => ({
  id: 'q',
  tool,
  term,
  label: term && 'zsh 1',
  at: 1,
  detail: '',
})

describe('session rules', () => {
  it('are made once per tool, terminal and session, and can be revoked', () => {
    const { approvals } = make()
    expect(approvals.allowUntil(ask(null), {})).toBe(false)
    expect(approvals.allowUntil(ask(A), {})).toBe(true)
    expect(approvals.allowUntil(ask(A), {})).toBe(true)
    expect(approvals.allowUntil(ask(A), { session: 's' })).toBe(true)
    const rules = approvals.sessionRules()
    expect(rules).toHaveLength(2)
    expect(approvals.revoke(rules[0]?.id ?? '')).toBe(true)
    expect(approvals.revoke('nope')).toBe(false)
  })

  it('do not leave the terminal they were made for', () => {
    const { approvals } = make()
    approvals.allowUntil(ask(A), {})
    const where = { term: B, label: 'zsh 2' }
    expect(approvals.decide({ tool: 'Bash' }, where, {})).toBeUndefined()
    expect(approvals.decide({ tool: 'Bash' }, { term: A, label: 'zsh 1' }, {})).toBe('session rule')
    expect(approvals.decide({ tool: 'Bash' }, { term: null, label: null }, {})).toBeUndefined()
  })
})

describe('a terminal without a name', () => {
  it('still gets rules, with an empty name', () => {
    const { approvals, lines } = make(['Bash'])
    expect(approvals.decide({ tool: 'Bash', command: 'ls' }, { term: A, label: null }, {})).toBe(
      'default rule',
    )
    expect(lines[0]).toContain('"term":""')
    expect(approvals.allowUntil({ ...ask(A), label: null }, {})).toBe(true)
    expect(approvals.sessionRules()[0]?.label).toBe('')
  })
})

describe('the state of Claude sessions', () => {
  it('changes only when something changes, and keeps a known name', () => {
    const { approvals } = make()
    let changes = 0
    const off = approvals.watch(() => {
      changes += 1
    })
    approvals.mark(null, null, 'done')
    approvals.mark(A, 'zsh 1', 'waiting')
    approvals.mark(A, 'zsh 1', 'waiting')
    approvals.mark(A, null, 'working')
    expect(changes).toBe(2)
    expect(approvals.claude()).toMatchObject([{ terminal: A, label: 'zsh 1', state: 'working' }])
    approvals.mark(B, null, 'done')
    expect(approvals.claude()[1]?.label).toBe('')
    expect(changes).toBe(3)
    off()
    approvals.mark(B, null, 'working')
    expect(changes).toBe(3)
  })
})

describe('the history', () => {
  it('is still told about when the file cannot be written', async () => {
    const { approvals, lines } = make(['Bash'], true)
    expect(approvals.decide({ tool: 'Bash', command: 'ls' }, { term: A, label: 'zsh 1' }, {})).toBe(
      'default rule',
    )
    await approvals.record({ tool: 'Bash', label: null, allow: false, by: 'x' })
    expect(lines.some((line) => line.startsWith('approve.history_failed'))).toBe(true)
  })

  it('changes to the rules and the answers reach the watchers', async () => {
    const { approvals } = make()
    let changes = 0
    approvals.watch(() => {
      changes += 1
    })
    await approvals.rules.set('Read')
    await approvals.rules.remove('Read')
    await approvals.record({ tool: 'Bash', label: null, allow: true, by: 'x' })
    expect(changes).toBe(3)
    expect(approvals.answers()).toHaveLength(1)
    approvals.track('q', { cwd: '/x' })
    approvals.untrack('q')
    expect(approvals.originOf('q')).toEqual({})
    expect(approvals.wheres([ask(A)])).toEqual([{ id: 'q', cwd: null }])
  })
})
