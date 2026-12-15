import { z } from 'zod'
import { fromBase64Url } from './bytes.ts'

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
