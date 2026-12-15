import { describe, expect, it } from 'vitest'
import { fromBase64Url, fromUtf8, lengthPrefixed, toBase64Url, utf8 } from './bytes.ts'
import { ProtocolError } from './errors.ts'
import { signToken, verifyToken } from './token.ts'

const secret = utf8('0123456789abcdef0123456789abcdef')
const other = utf8('ffffffffffffffffffffffffffffffff')
const now = 1_700_000_000_000
const claims = { sub: 'device:abc_DEF-123', exp: now + 60_000 }

async function macFor(key: Uint8Array<ArrayBuffer>, payload: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ])
  const data = lengthPrefixed(utf8('copypasta token v1'), utf8(payload))
  return toBase64Url(new Uint8Array(await crypto.subtle.sign('HMAC', k, data)))
}

async function forge(json: string): Promise<string> {
  const payload = toBase64Url(utf8(json))
  return `${payload}.${await macFor(secret, payload)}`
}

describe('signToken', () => {
  it('produces <b64u json>.<b64u mac> that carries the claims', async () => {
    const token = await signToken(secret, claims)
    const [payload, mac, ...rest] = token.split('.')
    expect(rest).toEqual([])
    expect(JSON.parse(fromUtf8(fromBase64Url(payload ?? '')))).toEqual(claims)
    expect(fromBase64Url(mac ?? '')).toHaveLength(32)
    expect(mac).toBe(await macFor(secret, payload ?? ''))
  })

  it('accepts a string secret as its UTF-8 bytes', async () => {
    expect(await signToken('0123456789abcdef0123456789abcdef', claims)).toBe(
      await signToken(secret, claims),
    )
  })

  it('is deterministic for the same input', async () => {
    expect(await signToken(secret, claims)).toBe(await signToken(secret, claims))
  })

  it.each([
    ['empty sub', { sub: '', exp: 1 }],
    ['unknown prefix', { sub: 'admin:x', exp: 1 }],
    ['no id', { sub: 'device:', exp: 1 }],
    ['bad id characters', { sub: 'device:a b', exp: 1 }],
    ['id over 64 characters', { sub: `pair:${'a'.repeat(65)}`, exp: 1 }],
    ['fractional exp', { sub: 'pair:x', exp: 1.5 }],
    ['negative exp', { sub: 'pair:x', exp: -1 }],
    ['unsafe exp', { sub: 'pair:x', exp: 2 ** 53 }],
  ])('refuses to sign %s', async (_name, bad) => {
    await expect(signToken(secret, bad)).rejects.toThrow(ProtocolError)
  })

  it('refuses a secret shorter than 32 bytes', async () => {
    await expect(signToken(utf8('short'), claims)).rejects.toThrow(ProtocolError)
  })

  it('accepts a 64-character id', async () => {
    const sub = `pair:${'a'.repeat(64)}`
    expect(await verifyToken(secret, await signToken(secret, { sub, exp: now + 1 }), now)).toEqual({
      sub,
      exp: now + 1,
    })
  })
})

describe('verifyToken', () => {
  it('returns the claims for a fresh token', async () => {
    expect(await verifyToken(secret, await signToken(secret, claims), now)).toEqual(claims)
  })

  it('accepts a pair token', async () => {
    const c = { sub: 'pair:xyz', exp: now + 1 }
    expect(await verifyToken(secret, await signToken(secret, c), now)).toEqual(c)
  })

  it('rejects a token that expires exactly now and accepts one millisecond earlier', async () => {
    const edge = await signToken(secret, { sub: 'pair:x', exp: now })
    expect(await verifyToken(secret, edge, now)).toBeNull()
    expect(await verifyToken(secret, edge, now - 1)).toEqual({ sub: 'pair:x', exp: now })
  })

  it('rejects an expired token', async () => {
    expect(await verifyToken(secret, await signToken(secret, claims), now + 61_000)).toBeNull()
  })

  it('rejects altered claims with the old MAC', async () => {
    const [, mac] = (await signToken(secret, claims)).split('.')
    const payload = toBase64Url(utf8(JSON.stringify({ sub: 'device:evil', exp: claims.exp })))
    expect(await verifyToken(secret, `${payload}.${mac}`, now)).toBeNull()
    const longer = toBase64Url(utf8(JSON.stringify({ sub: claims.sub, exp: claims.exp + 1e9 })))
    expect(await verifyToken(secret, `${longer}.${mac}`, now)).toBeNull()
  })

  it('rejects an altered MAC in every byte', async () => {
    const [payload, mac] = (await signToken(secret, claims)).split('.')
    const bytes = fromBase64Url(mac ?? '')
    for (let i = 0; i < bytes.length; i++) {
      const flipped = new Uint8Array(bytes)
      flipped[i] = (flipped[i] ?? 0) ^ 1
      expect(await verifyToken(secret, `${payload}.${toBase64Url(flipped)}`, now)).toBeNull()
    }
  })

  it('rejects a token signed with another secret', async () => {
    expect(await verifyToken(other, await signToken(secret, claims), now)).toBeNull()
  })

  it('rejects any secret shorter than 32 bytes', async () => {
    expect(await verifyToken(utf8('short'), await signToken(secret, claims), now)).toBeNull()
  })

  it('rejects a MAC computed without the domain label', async () => {
    const payload = toBase64Url(utf8(JSON.stringify(claims)))
    const k = await crypto.subtle.importKey(
      'raw',
      secret,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    const mac = toBase64Url(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(payload))))
    expect(await verifyToken(secret, `${payload}.${mac}`, now)).toBeNull()
  })

  it.each([
    ['empty', ''],
    ['no dot', 'abc'],
    ['three parts', 'a.b.c'],
    ['empty parts', '.'],
    ['bad base64url payload', '!!!.AAAA'],
    ['bad base64url mac', 'AAAA.!!!'],
    ['padding', 'Zg==.Zg=='],
    ['over 1 KiB', `${'a'.repeat(1025)}.${'b'.repeat(43)}`],
  ])('returns null for a malformed token: %s', async (_name, token) => {
    expect(await verifyToken(secret, token, now)).toBeNull()
  })

  it('returns null for non-string input', async () => {
    for (const bad of [undefined, null, 5, {}, ['a.b'], new Uint8Array(3)]) {
      expect(await verifyToken(secret, bad, now)).toBeNull()
    }
  })

  it('returns null when the MAC is right but the payload is not valid claims', async () => {
    for (const json of [
      'not json',
      '[]',
      'null',
      '{"sub":"device:a"}',
      '{"sub":"device:a","exp":"9999999999999"}',
      '{"sub":"root:a","exp":9999999999999}',
      '{"sub":"device:a","exp":9999999999999,"extra":1}',
      '{"sub":"device:a","exp":99999999999.5}',
    ]) {
      expect(await verifyToken(secret, await forge(json), now)).toBeNull()
    }
  })

  it('accepts a forged-but-valid token, proving the helper matches signToken', async () => {
    const json = JSON.stringify(claims)
    expect(await forge(json)).toBe(await signToken(secret, claims))
  })

  it('returns null for a payload that is not valid UTF-8', async () => {
    const payload = toBase64Url(new Uint8Array([0xff, 0xfe]))
    expect(await verifyToken(secret, `${payload}.${await macFor(secret, payload)}`, now)).toBeNull()
  })
})
