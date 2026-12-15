import { z } from 'zod'
import { concat, fromBase64Url } from './bytes.ts'
import { ProtocolError } from './errors.ts'
import { b64uSchema } from './schemas.ts'

export type Identity = { privateKey: CryptoKey; publicKey: Uint8Array<ArrayBuffer> }
export type Ephemeral = { privateKey: CryptoKey; publicKey: Uint8Array<ArrayBuffer> }

const ECDSA = { name: 'ECDSA', hash: 'SHA-256' } as const
const jwkSchema = z.object({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  x: b64uSchema(32),
  y: b64uSchema(32),
  d: b64uSchema(32),
})

export type IdentityJwk = z.infer<typeof jwkSchema>

async function rawPublic(key: CryptoKey): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.exportKey('raw', key))
}

export async function generateIdentity(extractable = false): Promise<Identity> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    extractable,
    ['sign', 'verify'],
  )
  return { privateKey: pair.privateKey, publicKey: await rawPublic(pair.publicKey) }
}

export async function exportIdentity(identity: Identity): Promise<IdentityJwk> {
  try {
    return jwkSchema.parse(await crypto.subtle.exportKey('jwk', identity.privateKey))
  } catch {
    throw new ProtocolError('key is not extractable')
  }
}

export async function importIdentity(jwk: unknown): Promise<Identity> {
  const parsed = jwkSchema.safeParse(jwk)
  if (!parsed.success) throw new ProtocolError('invalid key')
  const { x, y, d } = parsed.data
  const publicKey = concat(new Uint8Array([4]), fromBase64Url(x), fromBase64Url(y))
  try {
    const privateKey = await crypto.subtle.importKey(
      'jwk',
      { kty: 'EC', crv: 'P-256', x, y, d },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    )
    return { privateKey, publicKey }
  } catch {
    throw new ProtocolError('invalid key')
  }
}

export async function importPublicKey(
  raw: Uint8Array,
  algorithm: 'ECDSA' | 'ECDH',
): Promise<CryptoKey> {
  if (raw.length !== 65 || raw[0] !== 4) throw new ProtocolError('invalid public key')
  try {
    return await crypto.subtle.importKey(
      'raw',
      new Uint8Array(raw),
      { name: algorithm, namedCurve: 'P-256' },
      true,
      algorithm === 'ECDSA' ? ['verify'] : [],
    )
  } catch {
    throw new ProtocolError('invalid public key')
  }
}

export async function signData(
  privateKey: CryptoKey,
  data: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.sign(ECDSA, privateKey, data))
}

export async function verifyData(
  publicKey: Uint8Array,
  data: Uint8Array<ArrayBuffer>,
  signature: Uint8Array,
): Promise<boolean> {
  const key = await importPublicKey(publicKey, 'ECDSA')
  return (
    signature.length === 64 &&
    (await crypto.subtle.verify(ECDSA, key, new Uint8Array(signature), data))
  )
}

export async function generateEphemeral(): Promise<Ephemeral> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ])
  return { privateKey: pair.privateKey, publicKey: await rawPublic(pair.publicKey) }
}

export async function deriveShared(
  privateKey: CryptoKey,
  peerPublic: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const peer = await importPublicKey(peerPublic, 'ECDH')
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, privateKey, 256),
  )
}
