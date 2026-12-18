import {
  ACTIONS,
  type AgentMessage,
  type Assertion,
  approveChallenge,
  approveSessionChallenge,
  FEATURE_APPROVE,
  FEATURE_APPROVE_HISTORY,
  FEATURE_APPROVE_RULES,
  FEATURE_APPROVE_SESSION,
  FEATURE_APPROVE_SESSIONS,
  FEATURE_APPROVE_VERIFY,
  FEATURE_APPROVE_WHERE,
  FEATURE_NOTIFY,
  type PhoneMessage,
  parseRule,
  randomBytes,
  ruleChallenge,
  toBase64Url,
} from '@copy-pasta/protocol'
import type { Approvals } from './approvals.ts'
import type { Asks } from './asks.ts'
import type { Notifier } from './notifier.ts'

const NONCE_MS = 60_000

export type PushHub = { notifier: Notifier; asks: Asks; approvals: Approvals }

export type PushMessage = Extract<
  PhoneMessage,
  {
    t:
      | 'push.get'
      | 'push.set'
      | 'push.modes'
      | 'push.off'
      | 'ask.get'
      | 'ask.answer'
      | 'ask.begin'
      | 'ask.approve'
      | 'ask.session'
      | 'rules.get'
      | 'rule.begin'
      | 'rule.add'
      | 'rule.remove'
      | 'rule.revoke'
      | 'claude.get'
      | 'answers.get'
      | 'ask.where'
  }
>

type PushControlDeps = {
  hub?: PushHub | undefined
  self: { id: string; name: string }
  audit(action: string, detail?: string): void
  now(): number
  // The check of an Approve failed and the phone has the error.
  failed(): void
  // Checks a passkey assertion of this device against a challenge, as the unlock does. False when it does not pass.
  verify(assertion: Assertion, challenge: string): Promise<boolean>
  post(message: AgentMessage): Promise<void>
}

// The feature names of this file. A phone asks only for what is listed. See docs/protocol.md, "Notifications and approvals".
export function pushFeatures({ push }: { push?: PushHub | undefined }): string[] {
  return push
    ? [
        FEATURE_NOTIFY,
        FEATURE_APPROVE,
        FEATURE_APPROVE_VERIFY,
        FEATURE_APPROVE_RULES,
        FEATURE_APPROVE_SESSION,
        FEATURE_APPROVE_SESSIONS,
        FEATURE_APPROVE_HISTORY,
        FEATURE_APPROVE_WHERE,
      ]
    : []
}

export function createPushControl(deps: PushControlDeps) {
  const { hub, self, post } = deps
  let unwatchAsks: (() => void) | undefined
  let unwatchState: (() => void) | undefined
  // Which lists this phone asked for; each is sent again, unasked, when it changes.
  const subscribed = new Set<'rules' | 'claude' | 'answers' | 'where'>()
  // The nonce of each question that this phone began to approve, and of the rule it began to change; used once, and only for a
  // short time.
  const nonces = new Map<string, { nonce: string; expires: number }>()
  const RULE = 'rule'

  const refuse = (re: string, code: string, message: string) =>
    post({ t: 'error', code, message, re })

  function issue(key: string): string {
    const nonce = toBase64Url(randomBytes(32))
    nonces.set(key, { nonce, expires: deps.now() + NONCE_MS })
    return nonce
  }

  // The nonce of `key` if it is still good. Taking it uses it up.
  function take(key: string): string | undefined {
    const issued = nonces.get(key)
    nonces.delete(key)
    return issued && deps.now() <= issued.expires ? issued.nonce : undefined
  }

  // Ends what `ask.get` and `appr.get` started. The phone asks again after it unlocks.
  function forget(): void {
    unwatchAsks?.()
    unwatchAsks = undefined
    unwatchState?.()
    unwatchState = undefined
    subscribed.clear()
    nonces.clear()
  }

  return {
    forget,
    async handle(message: PushMessage): Promise<void> {
      const { re } = message
      if (!hub) return refuse(re, 'unsupported', 'this laptop cannot do that')
      const { notifier, asks, approvals } = hub
      const finish = async (re: string, id: string, allow: boolean) => {
        const ask = asks.answer(id, allow)
        if (!ask) return refuse(re, 'gone', 'that question is no longer waiting')
        // Who and where, never what was asked.
        deps.audit(
          ACTIONS.approval,
          [allow ? 'approved' : 'denied', ask.label].filter(Boolean).join(' '),
        )
        await approvals.record({ tool: ask.tool, label: ask.label, allow, by: self.name })
        return post({ t: 'ok', re })
      }
      // A passkey check that was made for this exact thing; a failure counts with the unlock failures.
      const checked = async (re: string, assertion: Assertion, challenge: Uint8Array) => {
        if (await deps.verify(assertion, toBase64Url(challenge))) return true
        await refuse(re, 'passkey_failed', 'the passkey check failed')
        deps.failed()
        return false
      }
      const lists = {
        rules: (re?: string): AgentMessage => ({
          t: 'rules.list',
          ...(re === undefined ? {} : { re }),
          defaults: approvals.rules.list(),
          sessions: approvals.sessionRules(),
        }),
        claude: (re?: string): AgentMessage => ({
          t: 'claude.list',
          ...(re === undefined ? {} : { re }),
          sessions: approvals.claude(),
        }),
        answers: (re?: string): AgentMessage => ({
          t: 'answers.list',
          ...(re === undefined ? {} : { re }),
          items: approvals.answers(),
        }),
        where: (re?: string): AgentMessage => ({
          t: 'ask.wheres',
          ...(re === undefined ? {} : { re }),
          items: approvals.wheres(asks.list()),
        }),
      }
      // The list now, and again after every change.
      const subscribe = (name: keyof typeof lists) => {
        subscribed.add(name)
        unwatchState ??= approvals.watch(() => {
          for (const each of subscribed) void post(lists[each]())
        })
        return post(lists[name](re))
      }
      switch (message.t) {
        case 'push.get':
          return post({
            t: 'push.info',
            re,
            key: notifier.publicKey,
            ...notifier.info(self.id),
          })
        case 'push.set':
          if (!notifier.accepts(message.sub.endpoint)) {
            return refuse(re, 'bad_endpoint', 'that push address is not accepted')
          }
          await notifier.subscribe(self.id, message.sub, message.modes)
          deps.audit(ACTIONS.notification, 'on')
          return post({ t: 'ok', re })
        case 'push.modes':
          if (!(await notifier.setModes(self.id, message.modes))) {
            return refuse(re, 'not_on', 'notifications are not on for this device')
          }
          return post({ t: 'ok', re })
        case 'push.off':
          if (await notifier.unsubscribe(self.id)) deps.audit(ACTIONS.notification, 'off')
          return post({ t: 'ok', re })
        case 'ask.get': {
          unwatchAsks?.()
          unwatchAsks = asks.watch({
            added: (ask) => void post({ t: 'ask.new', ask }),
            gone: (id) => void post({ t: 'ask.gone', id }),
          })
          return post({ t: 'ask.list', re, asks: asks.list() })
        }
        case 'rules.get':
          return subscribe('rules')
        case 'claude.get':
          return subscribe('claude')
        case 'answers.get':
          return subscribe('answers')
        case 'ask.where':
          return subscribe('where')
        case 'ask.begin': {
          if (!asks.list().some((ask) => ask.id === message.id)) {
            return refuse(re, 'gone', 'that question is no longer waiting')
          }
          return post({ t: 'ask.challenge', re, id: message.id, nonce: issue(message.id) })
        }
        case 'ask.approve': {
          const nonce = take(message.id)
          if (nonce === undefined) {
            return refuse(re, 'challenge', 'ask for a new passkey challenge first')
          }
          if (!(await checked(re, message.assertion, await approveChallenge(message.id, nonce)))) {
            return
          }
          return finish(re, message.id, true)
        }
        case 'ask.session': {
          const nonce = take(message.id)
          if (nonce === undefined) {
            return refuse(re, 'challenge', 'ask for a new passkey challenge first')
          }
          const ask = asks.list().find((known) => known.id === message.id)
          if (!ask) return refuse(re, 'gone', 'that question is no longer waiting')
          if (ask.term === null) {
            return refuse(re, 'no_terminal', 'that question does not come from a terminal')
          }
          if (
            !(await checked(re, message.assertion, await approveSessionChallenge(ask.id, nonce)))
          ) {
            return
          }
          if (!approvals.allowUntil(ask, approvals.originOf(ask.id))) {
            return refuse(re, 'too_many', 'too many session rules; revoke one first')
          }
          deps.audit(ACTIONS.approval, `allowed ${ask.tool} until the terminal ends`)
          return finish(re, message.id, true)
        }
        case 'rule.revoke': {
          if (!approvals.revoke(message.id)) return refuse(re, 'gone', 'that rule is already gone')
          deps.audit(ACTIONS.approval, 'session rule revoked')
          return post({ t: 'ok', re })
        }
        case 'rule.begin': {
          const rule = parseRule(message.rule)
          if (!rule.ok) return refuse(re, 'bad_rule', rule.error)
          return post({ t: 'rule.challenge', re, nonce: issue(RULE) })
        }
        case 'rule.add': {
          const rule = parseRule(message.rule)
          if (!rule.ok) return refuse(re, 'bad_rule', rule.error)
          const nonce = take(RULE)
          if (nonce === undefined) {
            return refuse(re, 'challenge', 'ask for a new passkey challenge first')
          }
          if (!(await checked(re, message.assertion, await ruleChallenge(message.rule, nonce)))) {
            return
          }
          if (!(await approvals.rules.set(rule.text))) {
            return refuse(re, 'rule_failed', 'there are too many rules')
          }
          deps.audit(ACTIONS.approval, `rule added ${rule.rule.tool}`)
          return post({ t: 'ok', re })
        }
        case 'rule.remove': {
          const rule = parseRule(message.rule)
          if (!rule.ok || !(await approvals.rules.remove(rule.text))) {
            return refuse(re, 'gone', 'that rule is already gone')
          }
          deps.audit(ACTIONS.approval, `rule removed ${rule.rule.tool}`)
          return post({ t: 'ok', re })
        }
        case 'ask.answer': {
          // An Approve needs a fresh passkey check, which `ask.approve` carries.
          if (message.allow) return refuse(re, 'passkey_required', 'approving needs the passkey')
          return finish(re, message.id, false)
        }
      }
    },
  }
}
