import {
  ACTIONS,
  type AgentMessage,
  FEATURE_APPROVE,
  FEATURE_NOTIFY,
  type PhoneMessage,
} from '@copy-pasta/protocol'
import type { Asks } from './asks.ts'
import type { Notifier } from './notifier.ts'

export type PushHub = { notifier: Notifier; asks: Asks }

export type PushMessage = Extract<
  PhoneMessage,
  { t: 'push.get' | 'push.set' | 'push.modes' | 'push.off' | 'ask.get' | 'ask.answer' }
>

type PushControlDeps = {
  hub?: PushHub | undefined
  self: { id: string }
  audit(action: string, detail?: string): void
  post(message: AgentMessage): Promise<void>
}

// The feature names of this file. A phone asks only for what is listed. See docs/protocol.md, "Notifications and approvals".
export function pushFeatures({ push }: { push?: PushHub | undefined }): string[] {
  return push ? [FEATURE_NOTIFY, FEATURE_APPROVE] : []
}

export function createPushControl(deps: PushControlDeps) {
  const { hub, self, post } = deps
  let unwatch: (() => void) | undefined

  const refuse = (re: string, code: string, message: string) =>
    post({ t: 'error', code, message, re })

  // Ends what `ask.get` started. The phone asks again after it unlocks.
  function forget(): void {
    unwatch?.()
    unwatch = undefined
  }

  return {
    forget,
    async handle(message: PushMessage): Promise<void> {
      const { re } = message
      if (!hub) return refuse(re, 'unsupported', 'this laptop cannot do that')
      const { notifier, asks } = hub
      switch (message.t) {
        case 'push.get':
          return post({
            t: 'push.info',
            re,
            key: notifier.publicKey,
            ...notifier.info(self.id),
          })
        case 'push.set':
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
        case 'ask.answer': {
          const ask = asks.answer(message.id, message.allow)
          if (!ask) return refuse(re, 'gone', 'that question is no longer waiting')
          // Who and where, never what was asked.
          deps.audit(
            ACTIONS.approval,
            [message.allow ? 'approved' : 'denied', ask.label].filter(Boolean).join(' '),
          )
          return post({ t: 'ok', re })
        }
      }
    },
  }
}
