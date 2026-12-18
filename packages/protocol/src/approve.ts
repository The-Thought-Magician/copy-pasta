import { z } from 'zod'
import { fromBase64Url, lengthPrefixed, sha256, utf8 } from './bytes.ts'
import { MAX_ASKS } from './push.ts'
import { b64uSchema, idSchema } from './schemas.ts'
import { assertionSchema } from './webauthn.ts'

// Rules that answer a permission question without the phone, and the page that lists them.
// See docs/protocol.md, "Approval rules and the Approvals page".
const re = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)

// Rules and their edits, session rules and the Claude sessions list, and the history of answers.
export const FEATURE_APPROVE_RULES = 'approve.rules'
export const FEATURE_APPROVE_SESSIONS = 'approve.sessions'
export const FEATURE_APPROVE_HISTORY = 'approve.history'

export const MAX_RULE_TEXT = 300
export const MAX_RULES = 50
export const MAX_HISTORY = 50
export const MAX_UNTIL = 64
export const MAX_CLAUDE_SESSIONS = 16

// Tools whose rule may carry a path prefix; every other tool is allowed or not as a whole.
export const PATH_TOOLS = [
  'Read',
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
  'Grep',
  'Glob',
] as const

// A command with any of these is a chain, a redirect or a substitution, and no Bash rule allows it.
export const BASH_UNSAFE = /[;&|`<>()\n\r\0]/

export type Rule = { tool: string; prefix?: string }
export type RuleParse = { ok: true; rule: Rule; text: string } | { ok: false; error: string }

const TOOL = /^[A-Za-z0-9_.-]{1,64}$/
const CONTROL = /\p{Cc}/u

// `Read`, `Bash: git status`, `Edit: ~/code/app/`. The text comes back in its plain form.
export function parseRule(input: string): RuleParse {
  const text = input.trim()
  if (text === '') return { ok: false, error: 'The rule is empty.' }
  if (text.length > MAX_RULE_TEXT) return { ok: false, error: 'The rule is too long.' }
  if (CONTROL.test(text))
    return { ok: false, error: 'The rule has a line break or control character.' }
  const colon = text.indexOf(':')
  const tool = (colon < 0 ? text : text.slice(0, colon)).trim()
  if (!TOOL.test(tool)) return { ok: false, error: 'Start with a tool name such as Read or Bash.' }
  if (colon < 0) return { ok: true, rule: { tool }, text: tool }
  const prefix = text.slice(colon + 1).trim()
  if (prefix === '')
    return { ok: false, error: 'Write something after the colon, or leave it out.' }
  if (tool === 'Bash') {
    if (BASH_UNSAFE.test(prefix)) {
      return { ok: false, error: 'A Bash rule cannot hold ; & | ` < > ( ) or a line break.' }
    }
    return { ok: true, rule: { tool, prefix }, text: `${tool}: ${prefix}` }
  }
  if (!(PATH_TOOLS as readonly string[]).includes(tool)) {
    return { ok: false, error: 'Only Bash and file tools can have text after the colon.' }
  }
  const path = cleanPath(prefix)
  if (typeof path === 'object') return { ok: false, error: path.error }
  return { ok: true, rule: { tool, prefix: path }, text: `${tool}: ${path}` }
}

// A folder or file in a rule: absolute or under `~`, no `..`, no trailing slash.
function cleanPath(prefix: string): string | { error: string } {
  const home = prefix === '~' || prefix.startsWith('~/')
  if (!home && !prefix.startsWith('/')) return { error: 'A path starts with / or ~/.' }
  const parts = (home ? prefix.slice(1) : prefix).split('/').filter((p) => p !== '' && p !== '.')
  if (parts.includes('..')) return { error: 'A path cannot hold ..' }
  if (parts.length === 0 && !home) return { error: 'Use the tool name alone for every folder.' }
  return `${home ? '~' : ''}/${parts.join('/')}`.replace(/^~\/$/, '~')
}

// What the passkey signs to allow a tool in a terminal until it ends: bound to the question and a single-use nonce.
export function approveUntilChallenge(
  askId: string,
  nonce: string,
): Promise<Uint8Array<ArrayBuffer>> {
  return sha256(
    lengthPrefixed(utf8('copypasta approve-until v1'), fromBase64Url(askId), fromBase64Url(nonce)),
  )
}

// What the passkey signs to add a rule, or to change `old` into `rule`: bound to both texts and a single-use nonce.
export function ruleChallenge(
  rule: string,
  old: string | undefined,
  nonce: string,
): Promise<Uint8Array<ArrayBuffer>> {
  return sha256(
    lengthPrefixed(utf8('copypasta rule v1'), utf8(rule), utf8(old ?? ''), fromBase64Url(nonce)),
  )
}

const text = (max: number) => z.string().max(max)
const ruleText = z.string().min(1).max(MAX_RULE_TEXT)

export const CLAUDE_STATES = ['working', 'waiting', 'done'] as const

export const approvalsState = z.strictObject({
  // Where each waiting question runs, which the question itself does not say.
  waiting: z.array(z.strictObject({ id: idSchema, cwd: text(1000).nullable() })).max(MAX_ASKS),
  sessions: z
    .array(
      z.strictObject({
        term: idSchema,
        label: text(64),
        state: z.enum(CLAUDE_STATES),
        at: z.number().int().min(0),
      }),
    )
    .max(MAX_CLAUDE_SESSIONS),
  until: z
    .array(
      z.strictObject({
        id: idSchema,
        tool: text(64),
        term: idSchema,
        label: text(64),
        at: z.number().int().min(0),
      }),
    )
    .max(MAX_UNTIL),
  rules: z.array(ruleText).max(MAX_RULES),
  history: z
    .array(
      z.strictObject({
        at: z.number().int().min(0),
        tool: text(64),
        label: text(64).nullable(),
        allow: z.boolean(),
        by: text(64),
      }),
    )
    .max(MAX_HISTORY),
})
export type ApprovalsState = z.infer<typeof approvalsState>

export const approvePhoneMessages = [
  z.strictObject({ t: z.literal('appr.get'), re }),
  z.strictObject({ t: z.literal('ask.until'), re, id: idSchema, assertion: assertionSchema }),
  z.strictObject({ t: z.literal('until.revoke'), re, id: idSchema }),
  z.strictObject({ t: z.literal('rule.begin'), re, rule: ruleText, old: ruleText.optional() }),
  z.strictObject({
    t: z.literal('rule.set'),
    re,
    rule: ruleText,
    old: ruleText.optional(),
    assertion: assertionSchema,
  }),
  z.strictObject({ t: z.literal('rule.remove'), re, rule: ruleText }),
] as const

export const approveAgentMessages = [
  // The answer to `appr.get`, and after it, unasked, every time something in it changes.
  z.strictObject({ t: z.literal('appr.state'), re: re.optional(), ...approvalsState.shape }),
  z.strictObject({ t: z.literal('rule.challenge'), re, nonce: b64uSchema(32) }),
] as const
