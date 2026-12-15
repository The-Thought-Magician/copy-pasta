import { toBase64Url, utf8 } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { makePasskey } from '../test/passkey.ts'
import { webauthn } from './webauthn.ts'

const ORIGIN = 'https://paste.example.com'
const RP_ID = 'paste.example.com'
const challenge = toBase64Url(utf8('a challenge that is long enough to look real'))
const where = { origin: ORIGIN, rpId: RP_ID }

async function registered() {
  const passkey = await makePasskey(ORIGIN, RP_ID)
  const credential = await webauthn.register({
    response: await passkey.register(challenge),
    challenge,
    ...where,
  })
  if (!credential) throw new Error('registration failed')
  return { passkey, credential }
}

describe('webauthn.register', () => {
  it('accepts a signed registration and returns the credential', async () => {
    const { passkey, credential } = await registered()
    expect(credential.id).toBe(passkey.credentialId)
    expect(credential.publicKey).toEqual(passkey.cosePublicKey)
    expect(credential.counter).toBe(0)
  })

  it.each([
    ['wrong challenge', { challenge: toBase64Url(utf8('another challenge')) }, {}],
    ['wrong origin', {}, { origin: 'https://evil.example' }],
    ['wrong rp id', {}, { rpId: 'evil.example' }],
    ['no user verification', {}, { userVerified: false }],
    ['wrong ceremony type', {}, { type: 'webauthn.get' }],
    ['an attestation signed over other data', {}, { forgedAttestation: true }],
  ])('refuses %s', async (_name, input, options) => {
    const passkey = await makePasskey(ORIGIN, RP_ID)
    const credential = await webauthn.register({
      response: await passkey.register(challenge, options),
      challenge,
      ...where,
      ...input,
    })
    expect(credential).toBeUndefined()
  })

  it('refuses a response that is damaged', async () => {
    const passkey = await makePasskey(ORIGIN, RP_ID)
    const response = await passkey.register(challenge)
    response.response.attestationObject = 'AAAA'
    expect(await webauthn.register({ response, challenge, ...where })).toBeUndefined()
  })
})

describe('webauthn.authenticate', () => {
  async function attempt(
    options: Parameters<Awaited<ReturnType<typeof makePasskey>>['assert']>[1],
    override: { challenge?: string; counter?: number } = {},
  ) {
    const { passkey, credential } = await registered()
    return webauthn.authenticate({
      response: await passkey.assert(challenge, options),
      challenge: override.challenge ?? challenge,
      ...where,
      credential: { ...credential, counter: override.counter ?? credential.counter },
    })
  }

  it('accepts a signed assertion and returns the new counter', async () => {
    expect(await attempt({ counter: 5 })).toBe(5)
  })

  it('accepts counters that stay at zero', async () => {
    expect(await attempt({ counter: 0 })).toBe(0)
  })

  it.each([
    ['wrong challenge', {}, { challenge: toBase64Url(utf8('another challenge')) }],
    ['wrong origin', { origin: 'https://evil.example' }, {}],
    ['wrong rp id', { rpId: 'evil.example' }, {}],
    ['no user verification', { userVerified: false }, {}],
    ['a counter that did not increase', { counter: 4 }, { counter: 4 }],
    ['a counter that went back', { counter: 3 }, { counter: 4 }],
    ['wrong ceremony type', { type: 'webauthn.create' }, {}],
  ])('refuses %s', async (_name, options, override) => {
    expect(await attempt(options, override)).toBeUndefined()
  })

  it("refuses another device's credential", async () => {
    const mine = await registered()
    const other = await makePasskey(ORIGIN, RP_ID)
    const forged = await other.assert(challenge, { counter: 1 })
    const base = { challenge, ...where, credential: mine.credential }
    expect(await webauthn.authenticate({ ...base, response: forged })).toBeUndefined()
    const claimed = { ...forged, id: mine.passkey.credentialId, rawId: mine.passkey.credentialId }
    expect(await webauthn.authenticate({ ...base, response: claimed })).toBeUndefined()
  })

  it('refuses a raw id that differs from the id', async () => {
    const { passkey, credential } = await registered()
    const response = { ...(await passkey.assert(challenge, { counter: 1 })), rawId: 'AAAA' }
    expect(
      await webauthn.authenticate({ response, challenge, ...where, credential }),
    ).toBeUndefined()
  })

  it('refuses a signature that was altered', async () => {
    const { passkey, credential } = await registered()
    const response = await passkey.assert(challenge, { counter: 1 })
    const signature = response.response.signature
    response.response.signature = `${signature.slice(0, -4)}AAAA`
    expect(
      await webauthn.authenticate({ response, challenge, ...where, credential }),
    ).toBeUndefined()
  })
})
