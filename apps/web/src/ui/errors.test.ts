import { describe, expect, it } from 'vitest'
import { ConnectionLostError, RequestError } from '../net/connection.ts'
import { errorText } from './errors.ts'

describe('errorText', () => {
  it('says plainly when the connection is gone', () => {
    expect(errorText(new ConnectionLostError())).toBe(
      'The laptop is not connected. Try again when it is back.',
    )
  })

  it('passes on what the laptop said', () => {
    expect(errorText(new RequestError('denied', 'Not allowed'))).toBe('Not allowed')
  })

  it('falls back for anything else', () => {
    expect(errorText(new Error('internal detail'))).toBe('Something went wrong. Try again.')
    expect(errorText('x')).toBe('Something went wrong. Try again.')
  })
})
