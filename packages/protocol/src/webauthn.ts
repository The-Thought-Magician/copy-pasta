import { z } from 'zod'
import { b64uSchema } from './schemas.ts'

const b64u = b64uSchema()
const attachment = z.enum(['platform', 'cross-platform'])
const extensions = z.record(z.string(), z.unknown())

export const registrationSchema = z.strictObject({
  id: b64u,
  rawId: b64u,
  type: z.literal('public-key'),
  authenticatorAttachment: attachment.optional(),
  clientExtensionResults: extensions,
  response: z.strictObject({
    clientDataJSON: b64u,
    attestationObject: b64u,
    authenticatorData: b64u.optional(),
    transports: z.array(z.string()).optional(),
    publicKeyAlgorithm: z.number().int().optional(),
    publicKey: b64u.optional(),
  }),
})

export const assertionSchema = z.strictObject({
  id: b64u,
  rawId: b64u,
  type: z.literal('public-key'),
  authenticatorAttachment: attachment.optional(),
  clientExtensionResults: extensions,
  response: z.strictObject({
    clientDataJSON: b64u,
    authenticatorData: b64u,
    signature: b64u,
    userHandle: b64u.optional(),
  }),
})

export type Registration = z.infer<typeof registrationSchema>
export type Assertion = z.infer<typeof assertionSchema>
