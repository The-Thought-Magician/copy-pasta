import { describe, expect, it } from 'vitest'
import { bytesEqual, fromBase64Url, toBase64Url, utf8 } from './bytes.ts'
import { ProtocolError } from './errors.ts'
import {
  deriveShared,
  exportIdentity,
  generateEphemeral,
  generateIdentity,
  importIdentity,
  importPublicKey,
  signData,
  verifyData,
} from './keys.ts'

const message = utf8('transcript')

describe('identity keys', () => {
  it('are P-256 with a 65-byte uncompressed public point', async () => {
    const id = await generateIdentity()
    expect(id.publicKey).toHaveLength(65)
    expect(id.publicKey[0]).toBe(4)
    expect(id.privateKey.algorithm).toMatchObject({ name: 'ECDSA', namedCurve: 'P-256' })
  })

  it('are non-extractable by default and still sign', async () => {
    const id = await generateIdentity()
    expect(id.privateKey.extractable).toBe(false)
    await expect(exportIdentity(id)).rejects.toThrow(ProtocolError)
    const sig = await signData(id.privateKey, message)
    expect(sig).toHaveLength(64)
    expect(await verifyData(id.publicKey, message, sig)).toBe(true)
  })

  it('export and import as JWK and keep signing', async () => {
    const id = await generateIdentity(true)
    const jwk = await exportIdentity(id)
    expect(Object.keys(jwk).sort()).toEqual(['crv', 'd', 'kty', 'x', 'y'])
    expect(jwk.kty).toBe('EC')
    expect(jwk.crv).toBe('P-256')
    const back = await importIdentity(JSON.parse(JSON.stringify(jwk)))
    expect(bytesEqual(back.publicKey, id.publicKey)).toBe(true)
    expect(back.privateKey.extractable).toBe(false)
    const sig = await signData(back.privateKey, message)
    expect(await verifyData(id.publicKey, message, sig)).toBe(true)
  })

  it('refuse a bad JWK', async () => {
    const good = await exportIdentity(await generateIdentity(true))
    const other = await exportIdentity(await generateIdentity(true))
    const bad: unknown[] = [
      null,
      'jwk',
      {},
      { ...good, kty: 'RSA' },
      { ...good, crv: 'P-384' },
      { ...good, d: undefined },
      { ...good, x: undefined },
      { ...good, d: 'AAAA' },
      { ...good, x: `${good.x}A` },
      { ...good, y: '!'.repeat(43) },
      { ...good, x: other.x },
      { ...good, y: other.y },
      { ...good, d: other.d },
    ]
    for (const jwk of bad) {
      await expect(importIdentity(jwk)).rejects.toThrow(ProtocolError)
    }
  })
})

describe('signatures', () => {
  it('fail for another key, other data or a changed signature', async () => {
    const a = await generateIdentity()
    const b = await generateIdentity()
    const sig = await signData(a.privateKey, message)
    expect(await verifyData(b.publicKey, message, sig)).toBe(false)
    expect(await verifyData(a.publicKey, utf8('other'), sig)).toBe(false)
    const flipped = new Uint8Array(sig)
    flipped[10] = (flipped[10] ?? 0) ^ 1
    expect(await verifyData(a.publicKey, message, flipped)).toBe(false)
    expect(await verifyData(a.publicKey, message, new Uint8Array(64))).toBe(false)
  })

  it('fail for a signature that is not 64 bytes', async () => {
    const a = await generateIdentity()
    const sig = await signData(a.privateKey, message)
    expect(await verifyData(a.publicKey, message, sig.subarray(0, 63))).toBe(false)
    expect(await verifyData(a.publicKey, message, new Uint8Array([...sig, 0]))).toBe(false)
  })

  it('throw ProtocolError for an invalid public key', async () => {
    await expect(verifyData(new Uint8Array(65), message, new Uint8Array(64))).rejects.toThrow(
      ProtocolError,
    )
  })
})

describe('public key import', () => {
  it('accepts a real point for both algorithms', async () => {
    const id = await generateIdentity()
    expect((await importPublicKey(id.publicKey, 'ECDSA')).algorithm).toMatchObject({
      name: 'ECDSA',
    })
    const eph = await generateEphemeral()
    expect((await importPublicKey(eph.publicKey, 'ECDH')).algorithm).toMatchObject({ name: 'ECDH' })
  })

  it('rejects wrong lengths, wrong prefixes and points off the curve', async () => {
    const id = await generateIdentity()
    const compressed = new Uint8Array(33)
    compressed[0] = 2
    compressed.set(id.publicKey.subarray(1, 33), 1)
    const hybrid = new Uint8Array(id.publicKey)
    hybrid[0] = 6
    const offCurve = new Uint8Array(id.publicKey)
    offCurve[64] = (offCurve[64] ?? 0) ^ 1
    const zeros = new Uint8Array(65)
    zeros[0] = 4
    const ones = new Uint8Array(65).fill(1)
    ones[0] = 4
    const bad = [
      new Uint8Array(0),
      id.publicKey.subarray(0, 64),
      new Uint8Array([...id.publicKey, 0]),
      compressed,
      hybrid,
      offCurve,
      zeros,
      ones,
    ]
    for (const point of bad) {
      await expect(importPublicKey(point, 'ECDSA')).rejects.toThrow(ProtocolError)
      await expect(importPublicKey(point, 'ECDH')).rejects.toThrow(ProtocolError)
    }
  })
})

describe('ephemeral keys', () => {
  it('derive the same 32-byte secret on both sides', async () => {
    const a = await generateEphemeral()
    const b = await generateEphemeral()
    expect(a.publicKey).toHaveLength(65)
    expect(a.privateKey.extractable).toBe(false)
    const ab = await deriveShared(a.privateKey, b.publicKey)
    const ba = await deriveShared(b.privateKey, a.publicKey)
    expect(ab).toHaveLength(32)
    expect(bytesEqual(ab, ba)).toBe(true)
  })

  it('differ for a different peer', async () => {
    const a = await generateEphemeral()
    const b = await generateEphemeral()
    const c = await generateEphemeral()
    expect(bytesEqual(await deriveShared(a.privateKey, b.publicKey), await deriveShared(a.privateKey, c.publicKey))).toBe(false)
  })

  it('reject an invalid peer point', async () => {
    const a = await generateEphemeral()
    const ones = new Uint8Array(65).fill(1)
    ones[0] = 4
    await expect(deriveShared(a.privateKey, ones)).rejects.toThrow(ProtocolError)
    expect(toBase64Url(fromBase64Url('AAAA'))).toBe('AAAA')
  })
})
