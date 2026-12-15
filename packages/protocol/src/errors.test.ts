import { describe, expect, it } from 'vitest'
import { ProtocolError } from './errors.ts'

describe('ProtocolError', () => {
  it('is an Error with its own name and the given message', () => {
    const err = new ProtocolError('bad frame')
    expect(err).toBeInstanceOf(Error)
    expect(err).toBeInstanceOf(ProtocolError)
    expect(err.name).toBe('ProtocolError')
    expect(err.message).toBe('bad frame')
  })
})
