import { describe, expect, it } from 'vitest'
import { randomId, toBase64Url } from './bytes.ts'
import { b64uSchema, idSchema } from './schemas.ts'

describe('b64uSchema', () => {
  it('accepts canonical base64url of the exact length', () => {
    expect(b64uSchema(4).parse('AAAAAA')).toBe('AAAAAA')
    expect(b64uSchema(0).parse('')).toBe('')
  })

  it('rejects other lengths, padding and non-canonical text', () => {
    expect(b64uSchema(4).safeParse('AAAAA').success).toBe(false)
    expect(b64uSchema(4).safeParse('AAAAAAA').success).toBe(false)
    expect(b64uSchema(4).safeParse('AAAAAA==').success).toBe(false)
    expect(b64uSchema(1).safeParse('AB').success).toBe(false)
    expect(b64uSchema(4).safeParse(12).success).toBe(false)
  })

  it('without a length accepts any canonical text up to the cap', () => {
    expect(b64uSchema().safeParse(toBase64Url(new Uint8Array(10))).success).toBe(true)
    expect(b64uSchema().safeParse('!').success).toBe(false)
  })
})

describe('idSchema', () => {
  it('accepts ids from randomId and rejects look-alikes', () => {
    const id = randomId()
    expect(idSchema.parse(id)).toBe(id)
    expect(idSchema.safeParse(`${id}A`).success).toBe(false)
    expect(idSchema.safeParse(id.slice(1)).success).toBe(false)
    expect(idSchema.safeParse(`${id.slice(0, 21)}B`).success).toBe(false)
  })
})
