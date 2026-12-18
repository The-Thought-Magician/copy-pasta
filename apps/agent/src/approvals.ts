import type { Answer, Ask, ClaudeSession } from '@copy-pasta/protocol'
import { MAX_UNTIL, parseRule } from '@copy-pasta/protocol'
import type { HistoryStore, RuleStore } from './approvestore.ts'
import { errorCode, type Logger } from './log.ts'
import { type Call, type Fs, matchRule } from './rulematch.ts'
import type { Timers } from './timers.ts'

export type ClaudeState = 'working' | 'waiting' | 'done'
type SessionRule = { id: string; tool: string; term: string; label: string; at: number }

// Where a question came from, which the question that the phone sees does not say.
export type Origin = { cwd?: string | undefined; session?: string | undefined }

// What decides a question without the phone, and what the Approvals page shows. Session rules and Claude sessions are kept in
// memory only, so they end with the agent; they also end with the terminal they belong to.
export type Approvals = {
  // The kind of rule that allows this call at once, or undefined when the phone must be asked.
  // Only a terminal of this laptop's own can have a rule.
  decide(call: Call, where: { term: string | null; label: string | null }, origin: Origin): Kind
  // Allow a tool in a terminal until it ends. False when there are too many.
  allowUntil(ask: Ask, origin: Origin): boolean
  revoke(id: string): boolean
  track(askId: string, origin: Origin): void
  originOf(askId: string): Origin
  untrack(askId: string): void
  mark(term: string | null, label: string | null, state: ClaudeState): void
  // Writes who answered a question, never what it was.
  record(entry: { tool: string; label: string | null; allow: boolean; by: string }): Promise<void>
  rules: {
    list(): string[]
    set(rule: string, old?: string): Promise<boolean>
    remove(rule: string): Promise<boolean>
  }
  // Drops what belongs to a terminal that is gone.
  prune(): void
  claude(): ClaudeSession[]
  sessionRules(): { id: string; tool: string; terminal: string; label: string; at: number }[]
  answers(): Answer[]
  wheres(asks: Ask[]): { id: string; cwd: string | null }[]
  watch(listener: () => void): () => void
}

type Kind = 'session rule' | 'default rule' | undefined

type Deps = {
  rules: RuleStore
  history: HistoryStore
  terminals: { list(): { id: string }[] }
  fs: Fs
  timers: Timers
  newId(): string
  log: Logger
}

export function createApprovals(deps: Deps): Approvals {
  const { rules, history, terminals, timers, log } = deps
  const sessions = new Map<string, { label: string; state: ClaudeState; at: number }>()
  const until: (SessionRule & { session?: string | undefined })[] = []
  const origins = new Map<string, Origin>()
  const listeners = new Set<() => void>()
  const changed = () => {
    for (const listener of listeners) listener()
  }

  function prune(): void {
    const live = new Set(terminals.list().map((term) => term.id))
    const before = sessions.size + until.length
    for (const term of [...sessions.keys()]) if (!live.has(term)) sessions.delete(term)
    const kept = until.filter((rule) => live.has(rule.term))
    until.splice(0, until.length, ...kept)
    if (sessions.size + until.length !== before) changed()
  }

  function mark(term: string | null, label: string | null, state: ClaudeState): void {
    if (term === null) return
    const known = sessions.get(term)
    if (known?.state === state) return
    sessions.set(term, { label: label ?? known?.label ?? '', state, at: timers.now() })
    changed()
  }

  async function record(entry: {
    tool: string
    label: string | null
    allow: boolean
    by: string
  }): Promise<void> {
    try {
      await history.add({ at: timers.now(), ...entry })
    } catch (error) {
      log('approve.history_failed', { code: errorCode(error) })
    }
    changed()
  }

  return {
    decide(call, where, origin) {
      if (where.term === null) return undefined
      prune()
      const { term, label } = where
      const session = until.some(
        (rule) =>
          rule.tool === call.tool &&
          rule.term === term &&
          (rule.session === undefined || rule.session === origin.session),
      )
      const kind: Kind = session
        ? 'session rule'
        : rules.list().some((text) => {
              const parsed = parseRule(text)
              return parsed.ok && matchRule(parsed.rule, call, deps.fs)
            })
          ? 'default rule'
          : undefined
      if (!kind) return undefined
      // The tool and the terminal, never the command.
      log(`approve.by_${kind === 'session rule' ? 'session_rule' : 'rule'}`, {
        tool: call.tool,
        term: label ?? '',
      })
      mark(term, label, 'working')
      void record({ tool: call.tool, label, allow: true, by: kind })
      return kind
    },
    allowUntil(ask, origin) {
      if (ask.term === null) return false
      const same = until.find(
        (rule) =>
          rule.tool === ask.tool && rule.term === ask.term && rule.session === origin.session,
      )
      if (same) return true
      if (until.length >= MAX_UNTIL) return false
      until.push({
        id: deps.newId(),
        tool: ask.tool,
        term: ask.term,
        label: ask.label ?? '',
        at: timers.now(),
        ...(origin.session === undefined ? {} : { session: origin.session }),
      })
      changed()
      return true
    },
    revoke(id) {
      const at = until.findIndex((rule) => rule.id === id)
      if (at < 0) return false
      until.splice(at, 1)
      changed()
      return true
    },
    track(askId, origin) {
      origins.set(askId, origin)
      changed()
    },
    originOf: (askId) => origins.get(askId) ?? {},
    untrack(askId) {
      origins.delete(askId)
      changed()
    },
    mark,
    record,
    rules: {
      list: () => rules.list(),
      async set(rule, old) {
        const done = await rules.set(rule, old)
        changed()
        return done
      },
      async remove(rule) {
        const done = await rules.remove(rule)
        changed()
        return done
      },
    },
    prune,
    claude() {
      prune()
      return [...sessions].map(([terminal, { label, state, at }]) => ({
        terminal,
        label,
        state,
        since: at,
      }))
    },
    sessionRules() {
      prune()
      return until.map(({ id, tool, term, label, at }) => ({ id, tool, terminal: term, label, at }))
    },
    answers: () => history.list(),
    wheres: (asks) => asks.map((ask) => ({ id: ask.id, cwd: origins.get(ask.id)?.cwd ?? null })),
    watch(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
