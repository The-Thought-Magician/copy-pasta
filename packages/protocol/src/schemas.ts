import { z } from 'zod'
import { fromBase64Url } from './bytes.ts'
import { ProtocolError } from './errors.ts'

export function b64uSchema(byteLength?: number) {
  return z.string().refine((text) => {
    try {
      const bytes = fromBase64Url(text)
      return byteLength === undefined || bytes.length === byteLength
    } catch {
      return false
    }
  })
}

export const idSchema = b64uSchema(16)

export const deviceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)

export function parseOrThrow<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new ProtocolError('invalid message')
  return parsed.data
}

export const tokenSchema = z.string().regex(/^[A-Za-z0-9._-]{1,1024}$/)

export const historyIdSchema = z
  .string()
  .regex(/^\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\}$/)
