import {
  type Assertion,
  assertionSchema,
  type Registration,
  randomId,
  registrationSchema,
  toBase64Url,
} from '@copy-pasta/protocol'
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser'

export type PasskeyApi = {
  supported(): boolean
  startRegistration(args: { optionsJSON: PublicKeyCredentialCreationOptionsJSON }): Promise<unknown>
  startAuthentication(args: {
    optionsJSON: PublicKeyCredentialRequestOptionsJSON
  }): Promise<unknown>
}

type Schema<T> = { safeParse(value: unknown): { success: true; data: T } | { success: false } }

export class PasskeyError extends Error {
  readonly kind: 'cancelled' | 'unsupported' | 'failed'

  constructor(kind: PasskeyError['kind']) {
    super(kind)
    this.kind = kind
  }
}

const TIMEOUT_MS = 120_000
const CANCEL_NAMES = ['NotAllowedError', 'AbortError']

export function createPasskeys(api: PasskeyApi, rpId: string) {
  async function ceremony<T>(schema: Schema<T>, run: () => Promise<unknown>): Promise<T> {
    if (!api.supported()) throw new PasskeyError('unsupported')
    let result: unknown
    try {
      result = await run()
    } catch (error) {
      throw new PasskeyError(
        error instanceof Error && CANCEL_NAMES.includes(error.name) ? 'cancelled' : 'failed',
      )
    }
    const parsed = schema.safeParse(result)
    if (!parsed.success) throw new PasskeyError('failed')
    return parsed.data
  }

  return {
    register(challenge: Uint8Array, name: string): Promise<Registration> {
      const optionsJSON: PublicKeyCredentialCreationOptionsJSON = {
        challenge: toBase64Url(challenge),
        rp: { id: rpId, name: 'copy-pasta' },
        user: { id: randomId(), name, displayName: name },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        attestation: 'none',
        timeout: TIMEOUT_MS,
      }
      return ceremony(registrationSchema, () => api.startRegistration({ optionsJSON }))
    },
    assert(challenge: Uint8Array, credentialId: string): Promise<Assertion> {
      const optionsJSON: PublicKeyCredentialRequestOptionsJSON = {
        challenge: toBase64Url(challenge),
        rpId,
        allowCredentials: [{ id: credentialId, type: 'public-key' }],
        userVerification: 'required',
        timeout: TIMEOUT_MS,
      }
      return ceremony(assertionSchema, () => api.startAuthentication({ optionsJSON }))
    },
  }
}
