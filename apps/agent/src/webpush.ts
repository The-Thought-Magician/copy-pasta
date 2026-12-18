import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
  randomBytes,
  sign,
} from 'node:crypto'
import { join } from 'node:path'
import { fromBase64Url, type PushSubscription, toBase64Url, utf8 } from '@copy-pasta/protocol'
import { z } from 'zod'
import { check, parseJson, readSecretFile, writeFileAtomic } from './store.ts'

// Web Push by hand with node:crypto: RFC 8030 (delivery), RFC 8291 (aes128gcm encryption) and RFC 8292 (VAPID).
// The laptop holds the private key and posts straight to the push service of the phone.

export type Vapid = {
  // The 65-byte public key, base64url, as `applicationServerKey` wants it.
  publicKey: string
  privateKey: KeyObject
}

const jwkSchema = z.strictObject({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  x: z.string(),
  y: z.string(),
  d: z.string(),
})
const fileSchema = z.strictObject({ privateKey: jwkSchema })

function publicOf(privateKey: KeyObject): string {
  const jwk = createPublicKey(privateKey).export({ format: 'jwk' })
  return toBase64Url(
    Uint8Array.from([4, ...fromBase64Url(jwk.x as string), ...fromBase64Url(jwk.y as string)]),
  )
}

function fromJwk(jwk: z.infer<typeof jwkSchema>): Vapid {
  const privateKey = createPrivateKey({ key: jwk, format: 'jwk' })
  return { publicKey: publicOf(privateKey), privateKey }
}

// The key is made once and stays in the config folder with mode 0600, never in the repository or on Vercel.
export async function loadVapid(dir: string): Promise<Vapid> {
  const path = join(dir, 'vapid.json')
  const text = await readSecretFile(path)
  if (text !== undefined) {
    return fromJwk(check(fileSchema, parseJson(text, 'vapid.json'), 'vapid.json').privateKey)
  }
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = jwkSchema.parse(privateKey.export({ format: 'jwk' }))
  await writeFileAtomic(path, JSON.stringify({ privateKey: jwk }))
  return fromJwk(jwk)
}

const RECORD_SIZE = 4096

function expand(key: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Uint8Array {
  return new Uint8Array(hkdfSync('sha256', key, salt, info, length))
}

export type Ephemeral = { publicKey: Uint8Array; secret(peer: Uint8Array): Uint8Array }

export function newEphemeral(): Ephemeral {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  return {
    publicKey: new Uint8Array(ecdh.getPublicKey()),
    secret: (peer) => new Uint8Array(ecdh.computeSecret(peer)),
  }
}

// One record of aes128gcm (RFC 8291, section 3.4). The text of a push is far below one record.
export function encryptPayload(
  sub: Pick<PushSubscription, 'p256dh' | 'auth'>,
  plain: Uint8Array,
  options: { ephemeral?: Ephemeral; salt?: Uint8Array } = {},
): Uint8Array {
  if (plain.length > RECORD_SIZE - 17 - 1) throw new Error('push payload is too large')
  const ephemeral = options.ephemeral ?? newEphemeral()
  const salt = options.salt ?? new Uint8Array(randomBytes(16))
  const phone = fromBase64Url(sub.p256dh)
  const shared = ephemeral.secret(phone)
  const keyInfo = Uint8Array.from([...utf8('WebPush: info\0'), ...phone, ...ephemeral.publicKey])
  const ikm = expand(shared, fromBase64Url(sub.auth), keyInfo, 32)
  const key = expand(ikm, salt, utf8('Content-Encoding: aes128gcm\0'), 16)
  const nonce = expand(ikm, salt, utf8('Content-Encoding: nonce\0'), 12)
  const cipher = createCipheriv('aes-128-gcm', key, nonce)
  const body = Buffer.concat([cipher.update(Uint8Array.from([...plain, 2])), cipher.final()])
  const head = new Uint8Array(21 + ephemeral.publicKey.length)
  head.set(salt, 0)
  new DataView(head.buffer).setUint32(16, RECORD_SIZE)
  head[20] = ephemeral.publicKey.length
  head.set(ephemeral.publicKey, 21)
  return Uint8Array.from([...head, ...body, ...cipher.getAuthTag()])
}

function jwt(vapid: Vapid, audience: string, subject: string, exp: number): string {
  const part = (value: object) => toBase64Url(utf8(JSON.stringify(value)))
  const input = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: audience, exp, sub: subject })}`
  const signature = sign('sha256', utf8(input), {
    key: vapid.privateKey,
    dsaEncoding: 'ieee-p1363',
  })
  return `${input}.${toBase64Url(new Uint8Array(signature))}`
}

export type PushRequest = { url: string; headers: Record<string, string>; body: Uint8Array }

const DAY_S = 24 * 60 * 60

export function buildPush(
  vapid: Vapid,
  sub: PushSubscription,
  payload: object,
  options: {
    now: number
    subject: string
    urgent: boolean
    ephemeral?: Ephemeral
    salt?: Uint8Array
  },
): PushRequest {
  const { origin } = new URL(sub.endpoint)
  // Less than the 24 hours that RFC 8292 allows, and a clock that runs a little fast stays valid.
  const exp = Math.floor(options.now / 1000) + DAY_S / 2
  const token = jwt(vapid, origin, options.subject, exp)
  const encrypt = {
    ...(options.ephemeral ? { ephemeral: options.ephemeral } : {}),
    ...(options.salt ? { salt: options.salt } : {}),
  }
  return {
    url: sub.endpoint,
    headers: {
      authorization: `vapid t=${token}, k=${vapid.publicKey}`,
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      // A notification that waits an hour is no use: the push service drops it.
      ttl: '3600',
      urgency: options.urgent ? 'high' : 'normal',
    },
    body: encryptPayload(sub, utf8(JSON.stringify(payload)), encrypt),
  }
}

// Posts the request and answers the HTTP status, or 0 when the push service cannot be reached.
export type PushPost = (request: PushRequest) => Promise<number>

export const fetchPost: PushPost = async (request) => {
  try {
    const response = await fetch(request.url, {
      method: 'POST',
      headers: request.headers,
      body: Buffer.from(request.body),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    return response.status
  } catch {
    return 0
  }
}

const PRIVATE_V4 = [
  /^0\./,
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
]

// The laptop posts to this address, so it must be a public push service: https, a public name, nothing on the
// laptop or its network. With `allowLocal` (a test build) http on the loopback address is accepted as well.
export function pushEndpointAllowed(endpoint: string, allowLocal: boolean): boolean {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return false
  }
  if (url.username !== '' || url.password !== '') return false
  const host = url.hostname
  if (allowLocal && url.protocol === 'http:') return host === 'localhost' || host === '127.0.0.1'
  if (url.protocol !== 'https:') return false
  if (host.startsWith('[') || !host.includes('.')) return false
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return !PRIVATE_V4.some((re) => re.test(host))
  return !/\.(local|localhost|internal|lan|home|corp|intranet)$/.test(host)
}
