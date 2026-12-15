import { z } from 'zod'
import {
  concat,
  fromBase64Url,
  fromUtf8,
  lengthPrefixed,
  randomBytes,
  sha256,
  toBase64Url,
  utf8,
} from './bytes.ts'
import { ProtocolError } from './errors.ts'
import { importPublicKey } from './keys.ts'
import { b64uSchema, deviceIdSchema, idSchema, tokenSchema } from './schemas.ts'
import { type Registration, registrationSchema } from './webauthn.ts'

export type Offer = {
  id: string
  agentKey: Uint8Array<ArrayBuffer>
  secret: Uint8Array<ArrayBuffer>
  token: string
  exp: number
}

export type PairRequest = {
  deviceKey: Uint8Array<ArrayBuffer>
  name: string
  passkey: Registration
}
export type PairReply = { ok: true; deviceId: string; token: string } | { ok: false }
export type PairMessage = { t: 'pair'; salt: string; box: string }
export type PairedMessage = { t: 'paired'; box: string }

export type PhonePairing = {
  request(content: PairRequest): Promise<PairMessage>
  accept(message: unknown): Promise<PairReply>
}
export type AgentPairing = {
  accept(message: unknown): Promise<PairRequest>
  reply(content: PairReply): Promise<PairedMessage>
}

const MAX_OFFER_TEXT = 4096
const SALT_BYTES = 16
const PHONE_LABEL = 'copypasta pair phone v1'
const AGENT_LABEL = 'copypasta pair agent v1'

const offerSchema = z.strictObject({
  v: z.literal(1),
  id: idSchema,
  agentKey: b64uSchema(65),
  secret: b64uSchema(32),
  token: tokenSchema,
  exp: z.number().int().nonnegative(),
})

const requestSchema = z.strictObject({
  deviceKey: b64uSchema(65),
  name: z.string().regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,64}$/u),
  passkey: registrationSchema,
})

const replySchema = z.union([
  z.strictObject({ ok: z.literal(true), deviceId: deviceIdSchema, token: tokenSchema }),
  z.strictObject({ ok: z.literal(false) }),
])

export function encodeOffer(origin: string, offer: Offer): string {
  let base: URL
  try {
    base = new URL(origin)
  } catch {
    throw new ProtocolError('invalid origin')
  }
  if (base.protocol !== 'https:' && base.protocol !== 'http:') {
    throw new ProtocolError('invalid origin')
  }
  const json = JSON.stringify({
    v: 1,
    id: offer.id,
    agentKey: toBase64Url(offer.agentKey),
    secret: toBase64Url(offer.secret),
    token: offer.token,
    exp: offer.exp,
  })
  return `${base.origin}/#pair=${toBase64Url(utf8(json))}`
}

export function parseOffer(text: string, now: number): Offer {
  if (text.length > MAX_OFFER_TEXT) throw new ProtocolError('invalid offer')
  const trimmed = text.trim()
  const at = trimmed.indexOf('#pair=')
  const code = at < 0 ? trimmed : trimmed.slice(at + '#pair='.length)
  let json: unknown
  try {
    json = JSON.parse(fromUtf8(fromBase64Url(code)))
  } catch {
    throw new ProtocolError('invalid offer')
  }
  const parsed = offerSchema.safeParse(json)
  if (!parsed.success) throw new ProtocolError('invalid offer')
  const { id, agentKey, secret, token, exp } = parsed.data
  if (exp <= now) throw new ProtocolError('offer expired')
  return { id, agentKey: fromBase64Url(agentKey), secret: fromBase64Url(secret), token, exp }
}

export function pairChallenge(
  id: string,
  agentKey: Uint8Array,
  deviceKey: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  return sha256(lengthPrefixed(utf8('copypasta pair challenge v1'), utf8(id), agentKey, deviceKey))
}

export async function pairCode(
  id: string,
  agentKey: Uint8Array,
  deviceKey: Uint8Array,
): Promise<string> {
  const digest = await sha256(
    lengthPrefixed(utf8('copypasta pair code v1'), utf8(id), agentKey, deviceKey),
  )
  return String(new DataView(digest.buffer).getUint32(0) % 1_000_000).padStart(6, '0')
}

async function pairKey(
  offer: Offer,
  salt: Uint8Array,
  label: string,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', offer.secret, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: concat(utf8(offer.id), salt), info: utf8(label) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  )
}

const ZERO_NONCE = new Uint8Array(12)

async function seal(key: CryptoKey, content: object): Promise<string> {
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: ZERO_NONCE },
    key,
    utf8(JSON.stringify(content)),
  )
  return toBase64Url(new Uint8Array(ct))
}

const pairSchema = z.strictObject({
  t: z.literal('pair'),
  salt: b64uSchema(SALT_BYTES),
  box: b64uSchema(),
})
const pairedSchema = z.strictObject({ t: z.literal('paired'), box: b64uSchema() })

async function open(key: CryptoKey, box: string): Promise<unknown> {
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ZERO_NONCE },
      key,
      fromBase64Url(box),
    )
    return JSON.parse(fromUtf8(new Uint8Array(plain)))
  } catch {
    throw new ProtocolError('invalid pairing message')
  }
}

function once(): () => void {
  let used = false
  return () => {
    if (used) throw new ProtocolError('pairing key already used')
    used = true
  }
}

export async function phonePairing(offer: Offer): Promise<PhonePairing> {
  const salt = randomBytes(SALT_BYTES)
  const sendKey = await pairKey(offer, salt, PHONE_LABEL, 'encrypt')
  const recvKey = await pairKey(offer, salt, AGENT_LABEL, 'decrypt')
  const useSendKey = once()
  return {
    async request(content) {
      useSendKey()
      const parsed = requestSchema.safeParse({
        ...content,
        deviceKey: toBase64Url(content.deviceKey),
      })
      if (!parsed.success) throw new ProtocolError('invalid pairing request')
      return { t: 'pair', salt: toBase64Url(salt), box: await seal(sendKey, parsed.data) }
    },
    async accept(message) {
      const framed = pairedSchema.safeParse(message)
      if (!framed.success) throw new ProtocolError('invalid pairing message')
      const parsed = replySchema.safeParse(await open(recvKey, framed.data.box))
      if (!parsed.success) throw new ProtocolError('invalid pairing reply')
      return parsed.data
    },
  }
}

export async function agentPairing(offer: Offer): Promise<AgentPairing> {
  const useSendKey = once()
  let sendKey: CryptoKey | undefined
  let taken = false
  return {
    async accept(message) {
      if (taken) throw new ProtocolError('offer already used')
      taken = true
      try {
        const framed = pairSchema.safeParse(message)
        if (!framed.success) throw new ProtocolError('invalid pairing message')
        const salt = fromBase64Url(framed.data.salt)
        const recvKey = await pairKey(offer, salt, PHONE_LABEL, 'decrypt')
        const parsed = requestSchema.safeParse(await open(recvKey, framed.data.box))
        if (!parsed.success) throw new ProtocolError('invalid pairing request')
        const deviceKey = fromBase64Url(parsed.data.deviceKey)
        await importPublicKey(deviceKey, 'ECDSA')
        sendKey = await pairKey(offer, salt, AGENT_LABEL, 'encrypt')
        return { deviceKey, name: parsed.data.name, passkey: parsed.data.passkey }
      } catch (error) {
        taken = false
        throw error
      }
    },
    async reply(content) {
      if (!sendKey) throw new ProtocolError('no pairing request yet')
      useSendKey()
      const parsed = replySchema.safeParse(content)
      if (!parsed.success) throw new ProtocolError('invalid pairing reply')
      return { t: 'paired', box: await seal(sendKey, parsed.data) }
    },
  }
}
