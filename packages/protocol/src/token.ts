import { z } from 'zod'
import { fromBase64Url, fromUtf8, lengthPrefixed, toBase64Url, utf8 } from './bytes.ts'
import { ProtocolError } from './errors.ts'

const MIN_SECRET = 32
const MAX_TOKEN = 1024
const LABEL = utf8('copypasta token v1')

export const subSchema = z.string().regex(/^(device|pair):[A-Za-z0-9_-]{1,64}$/)
const claimsSchema = z.strictObject({ sub: subSchema, exp: z.number().int().nonnegative() })

export type TokenClaims = z.infer<typeof claimsSchema>

function macKey(
  secret: Uint8Array | string,
  usage: 'sign' | 'verify',
): Promise<CryptoKey> | undefined {
  const raw = typeof secret === 'string' ? utf8(secret) : new Uint8Array(secret)
  if (raw.length < MIN_SECRET) return undefined
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, [usage])
}

export async function signToken(secret: Uint8Array | string, claims: TokenClaims): Promise<string> {
  const parsed = claimsSchema.safeParse(claims)
  const key = macKey(secret, 'sign')
  if (!parsed.success || !key) throw new ProtocolError('invalid token input')
  const payload = toBase64Url(utf8(JSON.stringify(parsed.data)))
  const mac = await crypto.subtle.sign('HMAC', await key, lengthPrefixed(LABEL, utf8(payload)))
  return `${payload}.${toBase64Url(new Uint8Array(mac))}`
}

export async function verifyToken(
  secret: Uint8Array | string,
  token: unknown,
  now: number,
): Promise<TokenClaims | null> {
  const key = macKey(secret, 'verify')
  if (typeof token !== 'string' || token.length > MAX_TOKEN || !key) return null
  const parts = token.split('.')
  const [payload = '', mac = ''] = parts
  if (parts.length !== 2) return null
  let macBytes: Uint8Array<ArrayBuffer>
  let json: string
  try {
    macBytes = fromBase64Url(mac)
    json = fromUtf8(fromBase64Url(payload))
  } catch {
    return null
  }
  const data = lengthPrefixed(LABEL, utf8(payload))
  if (!(await crypto.subtle.verify('HMAC', await key, macBytes, data))) return null
  const claims = claimsSchema.safeParse(parseJson(json))
  return claims.success && claims.data.exp > now ? claims.data : null
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
