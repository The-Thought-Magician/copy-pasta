import { describe, expect, it, vi } from 'vitest'
import { assertion, registration } from '../../test/fixtures.ts'
import { createPasskeys, type PasskeyApi, PasskeyError } from './passkey.ts'

type Overrides = {
  supported?: () => boolean
  reg?: unknown
  auth?: unknown
  regError?: unknown
  authError?: unknown
}

function setup(o: Overrides = {}) {
  const startRegistration = vi.fn<PasskeyApi['startRegistration']>(async () => {
    if (o.regError) throw o.regError
    return o.reg ?? structuredClone(registration)
  })
  const startAuthentication = vi.fn<PasskeyApi['startAuthentication']>(async () => {
    if (o.authError) throw o.authError
    return o.auth ?? structuredClone(assertion)
  })
  const api: PasskeyApi = {
    supported: o.supported ?? (() => true),
    startRegistration,
    startAuthentication,
  }
  return {
    api: { startRegistration, startAuthentication },
    passkeys: createPasskeys(api, 'paste.example.com'),
  }
}

const challenge = new Uint8Array([1, 2, 3, 4])

async function failure(promise: Promise<unknown>): Promise<PasskeyError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(PasskeyError)
  return error as PasskeyError
}

describe('register', () => {
  it('asks for a user-verified resident passkey bound to the host and challenge', async () => {
    const { api, passkeys } = setup()
    expect(await passkeys.register(challenge, 'My phone')).toEqual(registration)
    const options: Record<string, unknown> = {
      ...api.startRegistration.mock.calls[0]?.[0].optionsJSON,
    }
    expect(options.challenge).toBe('AQIDBA')
    expect(options.rp).toEqual({ id: 'paste.example.com', name: 'copy-pasta' })
    expect(options.authenticatorSelection).toEqual({
      residentKey: 'preferred',
      userVerification: 'required',
    })
    expect(options.attestation).toBe('none')
    expect(options.pubKeyCredParams).toEqual([{ type: 'public-key', alg: -7 }])
    expect(options.user).toMatchObject({ name: 'My phone', displayName: 'My phone' })
    expect(typeof (options.user as { id: string }).id).toBe('string')
  })

  it('uses a fresh user id each time', async () => {
    const { api, passkeys } = setup()
    await passkeys.register(challenge, 'a')
    await passkeys.register(challenge, 'a')
    const ids = api.startRegistration.mock.calls.map((c) => c[0].optionsJSON.user.id)
    expect(ids[0]).not.toBe(ids[1])
  })

  it('says cancelled when the user dismisses the prompt', async () => {
    const cancel = Object.assign(new Error('x'), { name: 'NotAllowedError' })
    const { passkeys } = setup({ regError: cancel })
    expect((await failure(passkeys.register(challenge, 'a'))).kind).toBe('cancelled')
  })

  it('says failed for any other error', async () => {
    const { passkeys } = setup({ regError: new Error('boom') })
    expect((await failure(passkeys.register(challenge, 'a'))).kind).toBe('failed')
  })

  it('says failed when the answer does not fit the protocol', async () => {
    const { passkeys } = setup({ reg: { id: 1 } })
    expect((await failure(passkeys.register(challenge, 'a'))).kind).toBe('failed')
  })

  it('says unsupported without WebAuthn and does not call it', async () => {
    const { api, passkeys } = setup({ supported: () => false })
    expect((await failure(passkeys.register(challenge, 'a'))).kind).toBe('unsupported')
    expect(api.startRegistration).not.toHaveBeenCalled()
  })
})

describe('assert', () => {
  it('asks for user verification with the stored credential', async () => {
    const { api, passkeys } = setup()
    expect(await passkeys.assert(challenge, 'cred1')).toEqual(assertion)
    expect(api.startAuthentication.mock.calls[0]?.[0].optionsJSON).toMatchObject({
      challenge: 'AQIDBA',
      rpId: 'paste.example.com',
      userVerification: 'required',
      allowCredentials: [{ id: 'cred1', type: 'public-key' }],
    })
  })

  it('reports the same error kinds', async () => {
    const cancel = Object.assign(new Error('x'), { name: 'AbortError' })
    const a = setup({ authError: cancel })
    expect((await failure(a.passkeys.assert(challenge, 'c'))).kind).toBe('cancelled')
    const b = setup({ authError: new Error('x') })
    expect((await failure(b.passkeys.assert(challenge, 'c'))).kind).toBe('failed')
    const c = setup({ supported: () => false })
    expect((await failure(c.passkeys.assert(challenge, 'c'))).kind).toBe('unsupported')
  })
})
