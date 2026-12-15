import type { Assertion, Registration } from '@copy-pasta/protocol'
import { verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server'

export type Credential = { id: string; publicKey: Uint8Array<ArrayBuffer>; counter: number }

type Where = { challenge: string; origin: string; rpId: string }

export type Verifier = {
  register(input: Where & { response: Registration }): Promise<Credential | undefined>
  authenticate(
    input: Where & { response: Assertion; credential: Credential },
  ): Promise<number | undefined>
}

export const webauthn: Verifier = {
  async register({ response, challenge, origin, rpId }) {
    try {
      const result = await verifyRegistrationResponse({
        response: {
          id: response.id,
          rawId: response.rawId,
          type: 'public-key',
          clientExtensionResults: {},
          response: {
            clientDataJSON: response.response.clientDataJSON,
            attestationObject: response.response.attestationObject,
          },
        },
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRPID: rpId,
        requireUserPresence: true,
        requireUserVerification: true,
      })
      if (!result.verified) return undefined
      const { id, publicKey, counter } = result.registrationInfo.credential
      return { id, publicKey, counter }
    } catch {
      return undefined
    }
  },

  async authenticate({ response, challenge, origin, rpId, credential }) {
    if (response.id !== credential.id || response.rawId !== credential.id) return undefined
    try {
      const result = await verifyAuthenticationResponse({
        response: {
          id: response.id,
          rawId: response.rawId,
          type: 'public-key',
          clientExtensionResults: {},
          response: {
            clientDataJSON: response.response.clientDataJSON,
            authenticatorData: response.response.authenticatorData,
            signature: response.response.signature,
          },
        },
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRPID: rpId,
        credential,
        requireUserVerification: true,
      })
      return result.verified ? result.authenticationInfo.newCounter : undefined
    } catch {
      return undefined
    }
  },
}
