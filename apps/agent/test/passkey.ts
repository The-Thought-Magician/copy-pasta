import type { Assertion, Registration } from '@copy-pasta/protocol'
import { randomBytes, sha256, toBase64Url, utf8 } from '@copy-pasta/protocol'

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

const UP = 0x01
const UV = 0x04
const AT = 0x40

function head(major: number, value: number): Uint8Array {
  const base = major << 5
  if (value < 24) return new Uint8Array([base | value])
  if (value < 256) return new Uint8Array([base | 24, value])
  return new Uint8Array([base | 25, value >> 8, value & 0xff])
}

function cborInt(value: number): Uint8Array {
  return value >= 0 ? head(0, value) : head(1, -1 - value)
}
const cborBytes = (bytes: Uint8Array) => concat(head(2, bytes.length), bytes)
const cborText = (text: string) => concat(head(3, utf8(text).length), utf8(text))
const cborMap = (...pairs: Uint8Array[]) => concat(head(5, pairs.length / 2), ...pairs)

function derInteger(raw: Uint8Array): Uint8Array {
  let start = 0
  while (start < raw.length - 1 && raw[start] === 0) start += 1
  const body = raw.subarray(start)
  const padded = (body[0] ?? 0) & 0x80 ? concat(new Uint8Array([0]), body) : body
  return concat(new Uint8Array([0x02, padded.length]), padded)
}

function derSignature(raw: Uint8Array): Uint8Array {
  const body = concat(derInteger(raw.subarray(0, 32)), derInteger(raw.subarray(32)))
  return concat(new Uint8Array([0x30, body.length]), body)
}

function counterBytes(counter: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, counter)
  return out
}

export type CeremonyOptions = {
  origin?: string
  rpId?: string
  userVerified?: boolean
  type?: string
  counter?: number
  forgedAttestation?: boolean
}

export type Passkey = {
  credentialId: string
  cosePublicKey: Uint8Array
  register(challenge: string, options?: CeremonyOptions): Promise<Registration>
  assert(challenge: string, options?: CeremonyOptions): Promise<Assertion>
}

export async function makePasskey(origin: string, rpId: string): Promise<Passkey> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  const cosePublicKey = cborMap(
    cborInt(1),
    cborInt(2),
    cborInt(3),
    cborInt(-7),
    cborInt(-1),
    cborInt(1),
    cborInt(-2),
    cborBytes(raw.subarray(1, 33)),
    cborInt(-3),
    cborBytes(raw.subarray(33, 65)),
  )
  const credentialIdBytes = randomBytes(32)
  const credentialId = toBase64Url(credentialIdBytes)

  async function clientData(type: string, challenge: string, at: string): Promise<Uint8Array> {
    return utf8(JSON.stringify({ type, challenge, origin: at, crossOrigin: false }))
  }

  return {
    credentialId,
    cosePublicKey,
    async register(challenge, options = {}) {
      const at = options.rpId ?? rpId
      const flags = UP | AT | (options.userVerified === false ? 0 : UV)
      const credentialData = concat(
        new Uint8Array(16),
        new Uint8Array([0, credentialIdBytes.length]),
        credentialIdBytes,
        cosePublicKey,
      )
      const authData = concat(
        await sha256(utf8(at)),
        new Uint8Array([flags]),
        counterBytes(options.counter ?? 0),
        credentialData,
      )
      const wrong = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        pair.privateKey,
        utf8('not the authenticator data'),
      )
      const attestationObject = cborMap(
        cborText('fmt'),
        cborText(options.forgedAttestation ? 'packed' : 'none'),
        cborText('attStmt'),
        options.forgedAttestation
          ? cborMap(
              cborText('alg'),
              cborInt(-7),
              cborText('sig'),
              cborBytes(derSignature(new Uint8Array(wrong))),
            )
          : cborMap(),
        cborText('authData'),
        cborBytes(authData),
      )
      const data = await clientData(
        options.type ?? 'webauthn.create',
        challenge,
        options.origin ?? origin,
      )
      return {
        id: credentialId,
        rawId: credentialId,
        type: 'public-key',
        clientExtensionResults: {},
        response: {
          clientDataJSON: toBase64Url(data),
          attestationObject: toBase64Url(attestationObject),
        },
      }
    },
    async assert(challenge, options = {}) {
      const flags = UP | (options.userVerified === false ? 0 : UV)
      const authData = concat(
        await sha256(utf8(options.rpId ?? rpId)),
        new Uint8Array([flags]),
        counterBytes(options.counter ?? 0),
      )
      const data = await clientData(
        options.type ?? 'webauthn.get',
        challenge,
        options.origin ?? origin,
      )
      const signed = concat(authData, await sha256(data))
      const signature = new Uint8Array(
        await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, signed),
      )
      return {
        id: credentialId,
        rawId: credentialId,
        type: 'public-key',
        clientExtensionResults: {},
        response: {
          clientDataJSON: toBase64Url(data),
          authenticatorData: toBase64Url(authData),
          signature: toBase64Url(derSignature(signature)),
        },
      }
    },
  }
}
