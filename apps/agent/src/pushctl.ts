import {
  ACTIONS,
  type AgentMessage,
  type Assertion,
  approveChallenge,
  FEATURE_APPROVE,
  FEATURE_APPROVE_VERIFY,
  FEATURE_NOTIFY,
  type PhoneMessage,
  randomBytes,
  toBase64Url,
} from '@copy-pasta/protocol'
import type { Asks } from './asks.ts'
import type { Notifier } from './notifier.ts'

const NONCE_MS = 60_000

export type PushHub = { notifier: Notifier; asks: Asks }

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
  }
>

type PushControlDeps = {
  hub?: PushHub | undefined
  self: { id: string }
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
  return push ? [FEATURE_NOTIFY, FEATURE_APPROVE, FEATURE_APPROVE_VERIFY] : []
}

export function createPushControl(deps: PushControlDeps) {
  const { hub, self, post } = deps
  let unwatch: (() => void) | undefined
  // The nonce of each question that this phone began to approve; used once, and only for a short time.
  const nonces = new Map<string, { nonce: string; expires: number }>()

  const refuse = (re: string, code: string, message: string) =>
    post({ t: 'error', code, message, re })

  // Ends what `ask.get` started. The phone asks again after it unlocks.
  function forget(): void {
    unwatch?.()
    unwatch = undefined
    nonces.clear()
  }

  return {
    forget,
    async handle(message: PushMessage): Promise<void> {
      const { re } = message
      if (!hub) return refuse(re, 'unsupported', 'this laptop cannot do that')
      const { notifier, asks } = hub
      const finish = (re: string, id: string, allow: boolean) => {
        const ask = asks.answer(id, allow)
        if (!ask) return refuse(re, 'gone', 'that question is no longer waiting')
        // Who and where, never what was asked.
        deps.audit(
          ACTIONS.approval,
          [allow ? 'approved' : 'denied', ask.label].filter(Boolean).join(' '),
        )
        return post({ t: 'ok', re })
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
          forget()
          unwatch = asks.watch({
            added: (ask) => void post({ t: 'ask.new', ask }),
            gone: (id) => void post({ t: 'ask.gone', id }),
          })
          return post({ t: 'ask.list', re, asks: asks.list() })
        }
        case 'ask.begin': {
          if (!asks.list().some((ask) => ask.id === message.id)) {
            return refuse(re, 'gone', 'that question is no longer waiting')
          }
          const nonce = toBase64Url(randomBytes(32))
          nonces.set(message.id, { nonce, expires: deps.now() + NONCE_MS })
          return post({ t: 'ask.challenge', re, id: message.id, nonce })
        }
        case 'ask.approve': {
          const issued = nonces.get(message.id)
          nonces.delete(message.id)
          if (!issued || deps.now() > issued.expires) {
            return refuse(re, 'challenge', 'ask for a new passkey challenge first')
          }
          const challenge = toBase64Url(await approveChallenge(message.id, issued.nonce))
          if (!(await deps.verify(message.assertion, challenge))) {
            await refuse(re, 'passkey_failed', 'the passkey check failed')
            return deps.failed()
          }
          return finish(re, message.id, true)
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
