import { z } from 'zod'
import { fromBase64Url, lengthPrefixed, randomBytes, sha256, toBase64Url, utf8 } from './bytes.ts'
import { type Channel, createChannel } from './channel.ts'
import { ProtocolError } from './errors.ts'
import {
  deriveShared,
  generateEphemeral,
  type Identity,
  importPublicKey,
  signData,
  verifyData,
} from './keys.ts'
import { b64uSchema, deviceIdSchema, parseOrThrow } from './schemas.ts'

const helloSchema = z.strictObject({
  t: z.literal('hello'),
  v: z.literal(1),
  deviceId: deviceIdSchema,
  eph: b64uSchema(65),
  nonce: b64uSchema(32),
})
const welcomeSchema = z.strictObject({
  t: z.literal('welcome'),
  eph: b64uSchema(65),
  nonce: b64uSchema(32),
  sig: b64uSchema(64),
})
const finishSchema = z.strictObject({ t: z.literal('finish'), sig: b64uSchema(64) })

export type HelloMessage = z.infer<typeof helloSchema>
export type WelcomeMessage = z.infer<typeof welcomeSchema>
export type FinishMessage = z.infer<typeof finishSchema>

export type PhoneHandshake = {
  hello: HelloMessage
  finish(welcome: unknown): Promise<{
    message: FinishMessage
    channel: Channel
    transcript: Uint8Array<ArrayBuffer>
  }>
}

export type AgentHandshake = {
  welcome: WelcomeMessage
  finish(message: unknown): Promise<{ channel: Channel; transcript: Uint8Array<ArrayBuffer> }>
}

type Role = 'agent' | 'phone'

function transcriptOf(parts: {
  deviceId: string
  agentKey: Uint8Array
  deviceKey: Uint8Array
  phoneEph: Uint8Array
  agentEph: Uint8Array
  phoneNonce: Uint8Array
  agentNonce: Uint8Array
}): Promise<Uint8Array<ArrayBuffer>> {
  return sha256(
    lengthPrefixed(
      utf8('copypasta handshake v1'),
      utf8(parts.deviceId),
      parts.agentKey,
      parts.deviceKey,
      parts.phoneEph,
      parts.agentEph,
      parts.phoneNonce,
      parts.agentNonce,
    ),
  )
}

function signedBytes(role: Role, transcript: Uint8Array): Uint8Array<ArrayBuffer> {
  return lengthPrefixed(utf8(role), transcript)
}

async function sessionKey(
  shared: Uint8Array<ArrayBuffer>,
  transcript: Uint8Array<ArrayBuffer>,
  info: string,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: transcript, info: utf8(info) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  )
}

async function channelFor(
  role: Role,
  shared: Uint8Array<ArrayBuffer>,
  transcript: Uint8Array<ArrayBuffer>,
): Promise<Channel> {
  const toAgent = 'copypasta phone to agent v1'
  const toPhone = 'copypasta agent to phone v1'
  if (role === 'phone') {
    return createChannel(
      await sessionKey(shared, transcript, toAgent, 'encrypt'),
      await sessionKey(shared, transcript, toPhone, 'decrypt'),
    )
  }
  return createChannel(
    await sessionKey(shared, transcript, toPhone, 'encrypt'),
    await sessionKey(shared, transcript, toAgent, 'decrypt'),
  )
}

function oneShot(): () => void {
  let used = false
  return () => {
    if (used) throw new ProtocolError('handshake already finished')
    used = true
  }
}

async function checkSignature(
  key: Uint8Array,
  role: Role,
  transcript: Uint8Array<ArrayBuffer>,
  sig: string,
): Promise<void> {
  if (!(await verifyData(key, signedBytes(role, transcript), fromBase64Url(sig)))) {
    throw new ProtocolError('invalid signature')
  }
}

export function parseHello(message: unknown): HelloMessage {
  return parseOrThrow(helloSchema, message)
}

export function unlockChallenge(transcript: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  return sha256(lengthPrefixed(utf8('copypasta unlock v1'), transcript))
}

export async function startPhone(
  identity: Identity,
  agentKey: Uint8Array,
  deviceId: string,
): Promise<PhoneHandshake> {
  parseOrThrow(deviceIdSchema, deviceId)
  await importPublicKey(agentKey, 'ECDSA')
  const eph = await generateEphemeral()
  const nonce = randomBytes(32)
  const useOnce = oneShot()
  return {
    hello: {
      t: 'hello',
      v: 1,
      deviceId,
      eph: toBase64Url(eph.publicKey),
      nonce: toBase64Url(nonce),
    },
    async finish(raw) {
      useOnce()
      const welcome = parseOrThrow(welcomeSchema, raw)
      const agentEph = fromBase64Url(welcome.eph)
      const transcript = await transcriptOf({
        deviceId,
        agentKey,
        deviceKey: identity.publicKey,
        phoneEph: eph.publicKey,
        agentEph,
        phoneNonce: nonce,
        agentNonce: fromBase64Url(welcome.nonce),
      })
      await checkSignature(agentKey, 'agent', transcript, welcome.sig)
      const shared = await deriveShared(eph.privateKey, agentEph)
      const sig = await signData(identity.privateKey, signedBytes('phone', transcript))
      return {
        message: { t: 'finish', sig: toBase64Url(sig) },
        channel: await channelFor('phone', shared, transcript),
        transcript,
      }
    },
  }
}

export async function answerHello(
  identity: Identity,
  deviceKey: Uint8Array,
  rawHello: unknown,
): Promise<AgentHandshake> {
  const hello = parseHello(rawHello)
  await importPublicKey(deviceKey, 'ECDSA')
  const phoneEph = fromBase64Url(hello.eph)
  await importPublicKey(phoneEph, 'ECDH')
  const eph = await generateEphemeral()
  const nonce = randomBytes(32)
  const transcript = await transcriptOf({
    deviceId: hello.deviceId,
    agentKey: identity.publicKey,
    deviceKey,
    phoneEph,
    agentEph: eph.publicKey,
    phoneNonce: fromBase64Url(hello.nonce),
    agentNonce: nonce,
  })
  const sig = await signData(identity.privateKey, signedBytes('agent', transcript))
  const useOnce = oneShot()
  return {
    welcome: {
      t: 'welcome',
      eph: toBase64Url(eph.publicKey),
      nonce: toBase64Url(nonce),
      sig: toBase64Url(sig),
    },
    async finish(raw) {
      useOnce()
      const finish = parseOrThrow(finishSchema, raw)
      await checkSignature(deviceKey, 'phone', transcript, finish.sig)
      const shared = await deriveShared(eph.privateKey, phoneEph)
      return { channel: await channelFor('agent', shared, transcript), transcript }
    },
  }
}
