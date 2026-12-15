import {
  type AgentPairing,
  agentPairing,
  encodeOffer,
  type Identity,
  type Offer,
  type PairedMessage,
  type PairRequest,
  pairChallenge,
  pairCode,
  randomBytes,
  signToken,
  toBase64Url,
} from '@copy-pasta/protocol'
import { errorCode, type Logger } from './log.ts'
import type { DeviceStore } from './store.ts'
import type { Timers } from './timers.ts'
import type { Verifier } from './webauthn.ts'

export const OFFER_TTL_MS = 5 * 60_000
export const TOKEN_TTL_MS = 90 * 24 * 60 * 60_000

export type PairIo = {
  show(offer: { url: string; code: string; expiresAt: number }): void
  confirm(info: { name: string; code: string }): Promise<boolean>
}

export type PairResult =
  { ok: true; name: string; deviceId: string } | { ok: false; reason: string }

export type PairJob = { result: Promise<PairResult>; cancel(): void }

export type Pairing = {
  begin(io: PairIo): Promise<PairJob>
  accepts(id: string): boolean
  request(id: string, message: unknown, alive: () => boolean): Promise<PairedMessage | undefined>
}

type PairingDeps = {
  identity: Identity
  config: { origin: string; relaySecret: string }
  rpId: string
  devices: DeviceStore
  verifier: Verifier
  timers: Timers
  log: Logger
  newId(): string
}

type Entry = {
  offer: Offer
  pairing: AgentPairing
  io: PairIo
  used: boolean
  settle(result: PairResult): void
  cancelTimer(): void
}

export function createPairing(deps: PairingDeps): Pairing {
  const { identity, config, rpId, devices, verifier, timers, log, newId } = deps
  let current: Entry | undefined
  let starting = false

  function finish(id: string, result: PairResult): void {
    const entry = current
    if (entry?.offer.id !== id) return
    current = undefined
    entry.cancelTimer()
    entry.settle(result)
  }

  async function ask(entry: Entry, info: { name: string; code: string }): Promise<boolean> {
    const { promise, resolve } = Promise.withResolvers<boolean>()
    const cancel = timers.after(Math.max(0, entry.offer.exp - timers.now()), () => resolve(false))
    entry.io.confirm(info).then(resolve, () => resolve(false))
    const yes = await promise
    cancel()
    return yes
  }

  type Outcome =
    { ok: true; name: string; deviceId: string; token: string } | { ok: false; reason: string }

  async function judge(entry: Entry, request: PairRequest, alive: () => boolean): Promise<Outcome> {
    const { id } = entry.offer
    try {
      const challenge = toBase64Url(await pairChallenge(id, identity.publicKey, request.deviceKey))
      const credential = await verifier.register({
        response: request.passkey,
        challenge,
        origin: config.origin,
        rpId,
      })
      if (!credential) return { ok: false, reason: 'passkey' }
      const code = await pairCode(id, identity.publicKey, request.deviceKey)
      if (!(await ask(entry, { name: request.name, code }))) return { ok: false, reason: 'refused' }
      if (!alive()) return { ok: false, reason: 'phone disconnected' }
      const deviceId = newId()
      const now = timers.now()
      await devices.add({
        id: deviceId,
        name: request.name,
        deviceKey: toBase64Url(request.deviceKey),
        credentialId: credential.id,
        credentialPublicKey: toBase64Url(credential.publicKey),
        counter: credential.counter,
        addedAt: now,
      })
      const token = await signToken(config.relaySecret, {
        sub: `device:${deviceId}`,
        exp: now + TOKEN_TTL_MS,
      })
      return { ok: true, name: request.name, deviceId, token }
    } catch (error) {
      log('pair.failed', { code: errorCode(error) })
      return { ok: false, reason: 'error' }
    }
  }

  function accepts(id: string): boolean {
    return (
      current !== undefined &&
      current.offer.id === id &&
      !current.used &&
      timers.now() < current.offer.exp
    )
  }

  return {
    accepts,

    async begin(io) {
      if (current || starting) throw new Error('a pairing is already waiting')
      starting = true
      try {
        const id = newId()
        const exp = timers.now() + OFFER_TTL_MS
        const offer: Offer = {
          id,
          agentKey: identity.publicKey,
          secret: randomBytes(32),
          token: await signToken(config.relaySecret, { sub: `pair:${id}`, exp }),
          exp,
        }
        const { promise, resolve } = Promise.withResolvers<PairResult>()
        current = {
          offer,
          pairing: await agentPairing(offer),
          io,
          used: false,
          settle: resolve,
          cancelTimer: timers.after(OFFER_TTL_MS, () =>
            finish(id, { ok: false, reason: 'expired' }),
          ),
        }
        const url = encodeOffer(config.origin, offer)
        io.show({ url, code: url.slice(url.indexOf('#pair=') + '#pair='.length), expiresAt: exp })
        return { result: promise, cancel: () => finish(id, { ok: false, reason: 'cancelled' }) }
      } finally {
        starting = false
      }
    },

    async request(id, message, alive) {
      const entry = current
      if (!entry || !accepts(id)) return undefined
      let request: PairRequest
      try {
        request = await entry.pairing.accept(message)
      } catch {
        return undefined
      }
      entry.used = true
      const outcome = await judge(entry, request, alive)
      const reply = await entry.pairing.reply(
        outcome.ok ? { ok: true, deviceId: outcome.deviceId, token: outcome.token } : { ok: false },
      )
      if (outcome.ok) log('pair.accepted', { device: outcome.name })
      finish(
        id,
        outcome.ok ? { ok: true, name: outcome.name, deviceId: outcome.deviceId } : outcome,
      )
      return reply
    },
  }
}
