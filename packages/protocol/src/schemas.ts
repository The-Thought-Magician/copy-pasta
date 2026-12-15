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
