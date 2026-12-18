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
// `ask.session`: allow a tool in a terminal until it ends, with a passkey.
export const FEATURE_APPROVE_SESSION = 'approve.session'
// `ask.where`: the working folder of each waiting question.
export const FEATURE_APPROVE_WHERE = 'approve.where'
export const FEATURE_APPROVE_HISTORY = 'approve.history'

export const MAX_RULE_TEXT = 300
export const MAX_RULES = 50
export const MAX_APPROVAL_HISTORY = 50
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
// A different label from an Approve, so that an Approve assertion cannot start a rule.
export function approveSessionChallenge(
  askId: string,
  nonce: string,
): Promise<Uint8Array<ArrayBuffer>> {
  return sha256(lengthPrefixed(utf8('cp-ask-session'), fromBase64Url(askId), fromBase64Url(nonce)))
}

// What the passkey signs to add a default rule: bound to the rule text and a single-use nonce.
export function ruleChallenge(rule: string, nonce: string): Promise<Uint8Array<ArrayBuffer>> {
  return sha256(lengthPrefixed(utf8('cp-rule-add'), utf8(rule), fromBase64Url(nonce)))
}

const text = (max: number) => z.string().max(max)
const ruleText = z.string().min(1).max(MAX_RULE_TEXT)
const at = z.number().int().min(0)

export const CLAUDE_STATES = ['working', 'waiting', 'done'] as const

export const claudeSessionSchema = z.strictObject({
  terminal: idSchema,
  label: text(64),
  state: z.enum(CLAUDE_STATES),
  since: at,
})
export const sessionRuleSchema = z.strictObject({
  id: idSchema,
  tool: text(64),
  terminal: idSchema,
  label: text(64),
  at,
})
export const answerSchema = z.strictObject({
  at,
  tool: text(64),
  label: text(64).nullable(),
  allow: z.boolean(),
  by: text(64),
})
export type ClaudeSession = z.infer<typeof claudeSessionSchema>
export type SessionRule = z.infer<typeof sessionRuleSchema>
export type Answer = z.infer<typeof answerSchema>

export const approvePhoneMessages = [
  z.strictObject({ t: z.literal('ask.session'), re, id: idSchema, assertion: assertionSchema }),
  z.strictObject({ t: z.literal('rules.get'), re }),
  z.strictObject({ t: z.literal('rule.begin'), re, rule: ruleText }),
  z.strictObject({ t: z.literal('rule.add'), re, rule: ruleText, assertion: assertionSchema }),
  z.strictObject({ t: z.literal('rule.remove'), re, rule: ruleText }),
  z.strictObject({ t: z.literal('rule.revoke'), re, id: idSchema }),
  z.strictObject({ t: z.literal('claude.get'), re }),
  z.strictObject({ t: z.literal('answers.get'), re }),
  z.strictObject({ t: z.literal('ask.where'), re }),
] as const

// After a `.get`, the laptop sends the same list again, without `re`, whenever it changes.
const again = re.optional()
export const approveAgentMessages = [
  z.strictObject({
    t: z.literal('rules.list'),
    re: again,
    defaults: z.array(ruleText).max(MAX_RULES),
    sessions: z.array(sessionRuleSchema).max(MAX_UNTIL),
  }),
  z.strictObject({ t: z.literal('rule.challenge'), re, nonce: b64uSchema(32) }),
  z.strictObject({
    t: z.literal('claude.list'),
    re: again,
    sessions: z.array(claudeSessionSchema).max(MAX_CLAUDE_SESSIONS),
  }),
  z.strictObject({
    t: z.literal('answers.list'),
    re: again,
    items: z.array(answerSchema).max(MAX_APPROVAL_HISTORY),
  }),
  // Where each waiting question runs, which the question itself does not say.
  z.strictObject({
    t: z.literal('ask.wheres'),
    re: again,
    items: z.array(z.strictObject({ id: idSchema, cwd: text(1000).nullable() })).max(MAX_ASKS),
  }),
] as const
