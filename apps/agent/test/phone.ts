import {
  generateIdentity,
  type Identity,
  type Offer,
  type PairMessage,
  pairChallenge,
  phonePairing,
  toBase64Url,
} from '@copy-pasta/protocol'
import { type CeremonyOptions, makePasskey, type Passkey } from './passkey.ts'

export type PairAttempt = {
  identity: Identity
  passkey: Passkey
  message: PairMessage
  accept: Awaited<ReturnType<typeof phonePairing>>['accept']
}

export async function attemptPairing(
  offer: Offer,
  where: { origin: string; rpId: string },
  options: { name?: string; ceremony?: CeremonyOptions; challenge?: string } = {},
): Promise<PairAttempt> {
  const identity = await generateIdentity()
  const passkey = await makePasskey(where.origin, where.rpId)
  const challenge =
    options.challenge ??
    toBase64Url(await pairChallenge(offer.id, offer.agentKey, identity.publicKey))
  const phone = await phonePairing(offer)
  const message = await phone.request({
    deviceKey: identity.publicKey,
    name: options.name ?? 'My Pixel',
    passkey: await passkey.register(challenge, options.ceremony),
  })
  return { identity, passkey, message, accept: phone.accept }
}
