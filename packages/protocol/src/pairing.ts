import { z } from 'zod'
import { fromBase64Url, fromUtf8, lengthPrefixed, sha256, toBase64Url, utf8 } from './bytes.ts'
import { ProtocolError } from './errors.ts'
import { importPublicKey } from './keys.ts'
import { b64uSchema, deviceIdSchema, idSchema } from './schemas.ts'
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
export type PairMessage = { t: 'pair'; box: string }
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
const PHONE_LABEL = 'copypasta pair phone v1'
const AGENT_LABEL = 'copypasta pair agent v1'
const tokenSchema = z.string().regex(/^[A-Za-z0-9._-]{1,1024}$/)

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
  label: string,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', offer.secret, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: utf8(offer.id), info: utf8(label) },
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

async function open(key: CryptoKey, tag: 'pair' | 'paired', message: unknown): Promise<unknown> {
  const parsed = z.strictObject({ t: z.literal(tag), box: b64uSchema() }).safeParse(message)
  if (!parsed.success) throw new ProtocolError('invalid pairing message')
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ZERO_NONCE },
      key,
      fromBase64Url(parsed.data.box),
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
  const sendKey = await pairKey(offer, PHONE_LABEL, 'encrypt')
  const recvKey = await pairKey(offer, AGENT_LABEL, 'decrypt')
  const useSendKey = once()
  return {
    async request(content) {
      useSendKey()
      const parsed = requestSchema.safeParse({
        ...content,
        deviceKey: toBase64Url(content.deviceKey),
      })
      if (!parsed.success) throw new ProtocolError('invalid pairing request')
      return { t: 'pair', box: await seal(sendKey, parsed.data) }
    },
    async accept(message) {
      const parsed = replySchema.safeParse(await open(recvKey, 'paired', message))
      if (!parsed.success) throw new ProtocolError('invalid pairing reply')
      return parsed.data
    },
  }
}

export async function agentPairing(offer: Offer): Promise<AgentPairing> {
  const recvKey = await pairKey(offer, PHONE_LABEL, 'decrypt')
  const sendKey = await pairKey(offer, AGENT_LABEL, 'encrypt')
  const useSendKey = once()
  let taken = false
  return {
    async accept(message) {
      if (taken) throw new ProtocolError('offer already used')
      taken = true
      try {
        const parsed = requestSchema.safeParse(await open(recvKey, 'pair', message))
        if (!parsed.success) throw new ProtocolError('invalid pairing request')
        const deviceKey = fromBase64Url(parsed.data.deviceKey)
        await importPublicKey(deviceKey, 'ECDSA')
        return { deviceKey, name: parsed.data.name, passkey: parsed.data.passkey }
      } catch (error) {
        taken = false
        throw error
      }
    },
    async reply(content) {
      useSendKey()
      const parsed = replySchema.safeParse(content)
      if (!parsed.success) throw new ProtocolError('invalid pairing reply')
      return { t: 'paired', box: await seal(sendKey, parsed.data) }
    },
  }
}
