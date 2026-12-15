import { describe, expect, it } from 'vitest'
import { makeToken } from '../../test/tokens.ts'
import { tokenExpired } from './token.ts'

describe('tokenExpired', () => {
  it('is false while the token is still valid', () => {
    expect(tokenExpired(makeToken(2000), 1000)).toBe(false)
  })

  it('is true at and after the expiry time, as the relay counts it', () => {
    expect(tokenExpired(makeToken(1000), 1000)).toBe(true)
    expect(tokenExpired(makeToken(1000), 5000)).toBe(true)
  })

  it.each([
    ['empty', ''],
    ['no dot', 'abc'],
    ['not base64url', '!!!.sig'],
    ['not json', `${Buffer.from('nope').toString('base64url')}.sig`],
    ['json without exp', `${Buffer.from('{"sub":"x"}').toString('base64url')}.sig`],
    ['exp is text', `${Buffer.from('{"exp":"9999999999999"}').toString('base64url')}.sig`],
    ['json null', `${Buffer.from('null').toString('base64url')}.sig`],
  ])('treats an unreadable token (%s) as expired', (_name, token) => {
    expect(tokenExpired(token, 1000)).toBe(true)
  })
})
