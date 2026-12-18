import {
  decodeFrame,
  encodeControlFrame,
  type Identity,
  pairChallenge,
  pairCode,
  parseOffer,
  phonePairing,
  type Registration,
} from '@copy-pasta/protocol'
import type { Store } from '../storage.ts'
import { PasskeyError } from './passkey.ts'
import type { OpenTransport, Transport } from './transport.ts'

export type PairFailure =
  | 'invalid'
  | 'expired'
  | 'elsewhere'
  | 'passkey-cancelled'
  | 'passkey-failed'
  | 'unsupported'
  | 'refused'
  | 'offline'
  | 'connection'
  | 'cancelled'
  | 'storage'
  | 'failed'

export type PairResult = { ok: true } | { ok: false; reason: PairFailure }

export type PairDeps = {
  now(): number
  open: OpenTransport
  passkeys: { register(challenge: Uint8Array, name: string): Promise<Registration> }
  store: Store
  schedule(task: () => void, ms: number): () => void
  // The address this app runs at. A code from another copy-pasta address is refused.
  origin: string
  deviceName: string
  generateIdentity(): Promise<Identity>
  onCode(code: string): void
}

const NO_AGENT = 4404

function passkeyReason(error: unknown): PairFailure {
  if (!(error instanceof PasskeyError)) return 'passkey-failed'
  if (error.kind === 'cancelled') return 'passkey-cancelled'
  return error.kind === 'unsupported' ? 'unsupported' : 'passkey-failed'
}

// A pairing link starts with the address it was made for; a bare code has none.
function fromElsewhere(text: string, origin: string): boolean {
  const at = text.indexOf('#pair=')
  if (at <= 0) return false
  try {
    return new URL(text.slice(0, at).trim()).origin !== origin
  } catch {
    return false
  }
}

export function startPairing(
  text: string,
  deps: PairDeps,
): { done: Promise<PairResult>; cancel(): void } {
  let settled = false
  let transport: Transport | undefined
  let cancelExpiry: (() => void) | undefined
  let resolve!: (result: PairResult) => void
  const done = new Promise<PairResult>((r) => {
    resolve = r
  })

  function finish(result: PairResult): void {
    if (settled) return
    settled = true
    cancelExpiry?.()
    transport?.close()
    resolve(result)
  }
  const fail = (reason: PairFailure) => finish({ ok: false, reason })

  async function run(): Promise<void> {
    if (fromElsewhere(text, deps.origin)) {
      fail('elsewhere')
      return
    }
    let offer: ReturnType<typeof parseOffer>
    try {
      offer = parseOffer(text, deps.now())
    } catch (error) {
      fail(error instanceof Error && /expired/.test(error.message) ? 'expired' : 'invalid')
      return
    }
    const identity = await deps.generateIdentity()
    const challenge = await pairChallenge(offer.id, offer.agentKey, identity.publicKey)
    let passkey: Registration
    try {
      passkey = await deps.passkeys.register(challenge, deps.deviceName)
    } catch (error) {
      fail(passkeyReason(error))
      return
    }
    if (settled) return
    const pairing = await phonePairing(offer)
    const request = await pairing.request({
      deviceKey: identity.publicKey,
      name: deps.deviceName,
      passkey,
    })
    deps.onCode(await pairCode(offer.id, offer.agentKey, identity.publicKey))
    cancelExpiry = deps.schedule(() => fail('expired'), Math.max(0, offer.exp - deps.now()))
    let handling: Promise<void> = Promise.resolve()
    const handle = async (bytes: Uint8Array): Promise<void> => {
      try {
        const frame = decodeFrame(bytes)
        if (frame.kind !== 0) throw new Error('unexpected frame')
        const reply = await pairing.accept(frame.value)
        if (!reply.ok) return fail('refused')
        await deps.store
          .save({
            deviceId: reply.deviceId,
            deviceKey: identity.privateKey,
            devicePublicKey: identity.publicKey,
            agentKey: offer.agentKey,
            credentialId: passkey.id,
            token: reply.token,
          })
          .catch(() => {
            throw new StorageError()
          })
        finish({ ok: true })
      } catch (error) {
        fail(error instanceof StorageError ? 'storage' : 'failed')
      }
    }
    transport = deps.open(offer.token, {
      onOpen: () => transport?.send(encodeControlFrame(request)),
      onMessage(bytes) {
        handling = handling.then(() => handle(bytes))
      },
      // The laptop closes right after its reply, which may still be being stored.
      onClose: (code) =>
        void handling.then(() => fail(code === NO_AGENT ? 'offline' : 'connection')),
    })
  }

  run().catch(() => fail('failed'))
  return { done, cancel: () => fail('cancelled') }
}

class StorageError extends Error {}
