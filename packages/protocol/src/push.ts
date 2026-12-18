import { z } from 'zod'
import { fromBase64Url, lengthPrefixed, sha256, utf8 } from './bytes.ts'
import { b64uSchema, idSchema } from './schemas.ts'
import { assertionSchema } from './webauthn.ts'

// Messages of the features `notify` and `approve`. See docs/protocol.md, "Notifications and approvals".
const re = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)

export const FEATURE_NOTIFY = 'notify'
export const FEATURE_APPROVE = 'approve'
// The laptop takes an Approve only with a passkey assertion made for that question (`ask.begin`, `ask.approve`).
export const FEATURE_APPROVE_VERIFY = 'approve.verify'

// What the passkey signs for an Approve: bound to the question and to a single-use nonce from the laptop.
export function approveChallenge(askId: string, nonce: string): Promise<Uint8Array<ArrayBuffer>> {
  return sha256(
    lengthPrefixed(utf8('copypasta approve v1'), fromBase64Url(askId), fromBase64Url(nonce)),
  )
}

export const MAX_DETAIL_TEXT = 2000
export const MAX_ASKS = 8

export const PUSH_KINDS = ['needs', 'done', 'command'] as const
export type PushKind = (typeof PUSH_KINDS)[number]
export const PUSH_MODES = ['loud', 'quiet', 'off'] as const

const mode = z.enum(PUSH_MODES)
export const pushModes = z.strictObject({ needs: mode, done: mode, command: mode })
export type PushModes = z.infer<typeof pushModes>
export const DEFAULT_MODES: PushModes = { needs: 'loud', done: 'loud', command: 'loud' }

// A push service is reached over https. A local address is allowed over http for tests, as for the web address.
const endpoint = z
  .string()
  .max(2048)
  .refine((text) => {
    try {
      const url = new URL(text)
      if (url.username !== '' || url.password !== '') return false
      return (
        url.protocol === 'https:' ||
        (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1'))
      )
    } catch {
      return false
    }
  })

export const pushSubscription = z.strictObject({
  endpoint,
  // The phone's P-256 public key (65 bytes) and its 16-byte secret, as `PushSubscription.toJSON()` gives them.
  p256dh: b64uSchema(65),
  auth: b64uSchema(16),
})
export type PushSubscription = z.infer<typeof pushSubscription>

const text = (max: number) => z.string().max(max)

export const askSchema = z.strictObject({
  id: idSchema,
  // The tool name only is in the push; `detail` is read from the laptop after unlock.
  tool: text(64),
  term: idSchema.nullable(),
  label: text(64).nullable(),
  at: z.number().int().min(0),
  detail: text(MAX_DETAIL_TEXT),
})
export type Ask = z.infer<typeof askSchema>

export const pushPhoneMessages = [
  z.strictObject({ t: z.literal('push.get'), re }),
  z.strictObject({ t: z.literal('push.set'), re, sub: pushSubscription, modes: pushModes }),
  z.strictObject({ t: z.literal('push.modes'), re, modes: pushModes }),
  z.strictObject({ t: z.literal('push.off'), re }),
  z.strictObject({ t: z.literal('ask.get'), re }),
  z.strictObject({ t: z.literal('ask.answer'), re, id: idSchema, allow: z.boolean() }),
  z.strictObject({ t: z.literal('ask.begin'), re, id: idSchema }),
  z.strictObject({ t: z.literal('ask.approve'), re, id: idSchema, assertion: assertionSchema }),
] as const

export const pushAgentMessages = [
  z.strictObject({
    t: z.literal('push.info'),
    re,
    // The laptop's VAPID public key (65 bytes), for `PushManager.subscribe`.
    key: b64uSchema(65),
    on: z.boolean(),
    modes: pushModes,
  }),
  z.strictObject({ t: z.literal('ask.list'), re, asks: z.array(askSchema).max(MAX_ASKS) }),
  z.strictObject({ t: z.literal('ask.challenge'), re, id: idSchema, nonce: b64uSchema(32) }),
  z.strictObject({ t: z.literal('ask.new'), ask: askSchema }),
  z.strictObject({ t: z.literal('ask.gone'), id: idSchema }),
] as const
