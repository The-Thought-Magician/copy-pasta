import { join } from 'node:path'
import { MAX_APPROVAL_HISTORY, MAX_RULES, parseRule } from '@copy-pasta/protocol'
import { z } from 'zod'
import { check, parseJson, readSecretFile, writeFileAtomic } from './store.ts'

// Default rules, edited from the phone: `approve-rules.json`, readable by the owner only.
export type RuleStore = {
  list(): string[]
  // Adds `rule`, or changes `old` into it. False when `old` is not there or the list is full.
  set(rule: string, old?: string): Promise<boolean>
  remove(rule: string): Promise<boolean>
}

export type HistoryEntry = {
  at: number
  tool: string
  label: string | null
  allow: boolean
  by: string
}

// The last answers, without what was asked: the tool, the terminal and who answered.
export type HistoryStore = {
  list(): HistoryEntry[]
  add(entry: HistoryEntry): Promise<void>
}

const ruleFile = z.strictObject({ rules: z.array(z.string().max(1000)).max(1000) })
const historyFile = z.strictObject({
  history: z
    .array(
      z.strictObject({
        at: z.number().int().min(0),
        tool: z.string().max(64),
        label: z.string().max(64).nullable(),
        allow: z.boolean(),
        by: z.string().max(64),
      }),
    )
    .max(1000),
})

// Writes one at a time, so that two changes cannot overwrite each other.
function writer() {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(task: () => Promise<T>): Promise<T> => {
    const done = tail.then(task)
    tail = done.catch(() => undefined)
    return done
  }
}

function buildRules(initial: string[], save: (text: string) => Promise<void>): RuleStore {
  // A hand-edited rule that is not valid never matches anything, so it is left out.
  let rules = initial.flatMap((text) => {
    const parsed = parseRule(text)
    return parsed.ok ? [parsed.text] : []
  })
  const queue = writer()
  // The edit sees the list as the writes before it left it.
  const change = (edit: (now: string[]) => { next: string[]; result: boolean }) =>
    queue(async () => {
      const { next, result } = edit(rules)
      if (next !== rules) {
        await save(JSON.stringify({ rules: next }))
        rules = next
      }
      return result
    })
  return {
    list: () => [...rules],
    set: (rule, old) =>
      change((now) => {
        const at = old === undefined ? -1 : now.indexOf(old)
        if (old !== undefined && at < 0) return { next: now, result: false }
        const without = now.filter((_, index) => index !== at)
        if (without.includes(rule)) return { next: at < 0 ? now : without, result: true }
        if (at < 0 && now.length >= MAX_RULES) return { next: now, result: false }
        return { next: at < 0 ? [...now, rule] : now.with(at, rule), result: true }
      }),
    remove: (rule) =>
      change((now) =>
        now.includes(rule)
          ? { next: now.filter((text) => text !== rule), result: true }
          : { next: now, result: false },
      ),
  }
}

function buildHistory(
  initial: HistoryEntry[],
  save: (text: string) => Promise<void>,
): HistoryStore {
  let entries = initial.slice(-MAX_APPROVAL_HISTORY)
  const queue = writer()
  return {
    list: () => entries.map((entry) => ({ ...entry })),
    add: (entry) =>
      queue(async () => {
        const { at, tool, label, allow, by } = entry
        const next = [...entries, { at, tool, label, allow, by }].slice(-MAX_APPROVAL_HISTORY)
        await save(JSON.stringify({ history: next }))
        entries = next
      }),
  }
}

export async function openRuleStore(dir: string): Promise<RuleStore> {
  const path = join(dir, 'approve-rules.json')
  const text = await readSecretFile(path)
  const rules =
    text === undefined
      ? []
      : check(ruleFile, parseJson(text, 'approve-rules.json'), 'approve-rules.json').rules
  return buildRules(rules, (data) => writeFileAtomic(path, data))
}

export async function openHistoryStore(dir: string): Promise<HistoryStore> {
  const path = join(dir, 'approve-history.json')
  const text = await readSecretFile(path)
  const history =
    text === undefined
      ? []
      : check(historyFile, parseJson(text, 'approve-history.json'), 'approve-history.json').history
  return buildHistory(history, (data) => writeFileAtomic(path, data))
}

export const memoryRuleStore = (rules: string[] = []): RuleStore =>
  buildRules(rules, async () => undefined)
export const memoryHistoryStore = (): HistoryStore => buildHistory([], async () => undefined)
