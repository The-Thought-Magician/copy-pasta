import { createPublicKey, verify } from 'node:crypto'
import { chmod, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fromBase64Url } from '@copy-pasta/protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { scratchDir } from '../test/scratch.ts'
import { decrypt, phone } from '../test/webpush.ts'
import { buildPush, encryptPayload, fetchPost, loadVapid, newEphemeral } from './webpush.ts'

describe('encryptPayload', () => {
  it('is what the phone can open: header, key id and one record', () => {
    const ua = phone()
    const body = encryptPayload(ua.sub, new TextEncoder().encode('hello push'))
    expect(new DataView(body.buffer, body.byteOffset).getUint32(16)).toBe(4096)
    expect(body[20]).toBe(65)
    expect(body[21]).toBe(4)
    expect(decrypt(body, ua)).toBe('hello push')
  })

  it('uses a new salt and key every time', () => {
    const ua = phone()
    const plain = new TextEncoder().encode('same')
    expect(encryptPayload(ua.sub, plain)).not.toEqual(encryptPayload(ua.sub, plain))
  })

  it('takes a given key pair and salt', () => {
    const ua = phone()
    const ephemeral = newEphemeral()
    const salt = new Uint8Array(16).fill(1)
    const body = encryptPayload(ua.sub, new Uint8Array([65]), { ephemeral, salt })
    expect(body.subarray(0, 16)).toEqual(salt)
    expect(body.subarray(21, 86)).toEqual(ephemeral.publicKey)
    expect(decrypt(body, ua)).toBe('A')
  })

  it('refuses text that does not fit one record', () => {
    const ua = phone()
    expect(() => encryptPayload(ua.sub, new Uint8Array(4079))).toThrow('too large')
    expect(decrypt(encryptPayload(ua.sub, new Uint8Array(4078).fill(66)), ua)).toHaveLength(4078)
  })
})

describe('buildPush', () => {
  it('signs a VAPID token for the push service and encrypts the payload', async () => {
    const vapid = await loadVapid(await scratchDir())
    const ua = phone()
    const request = buildPush(
      vapid,
      ua.sub,
      { k: 'done' },
      { now: 1_700_000_000_000, subject: 'https://paste.example.com', urgent: false },
    )
    expect(request.url).toBe(ua.sub.endpoint)
    expect(request.headers).toMatchObject({
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: '3600',
      urgency: 'normal',
    })
    const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(
      request.headers.authorization as string,
    )
    expect(match?.[4]).toBe(vapid.publicKey)
    const [, head, claims, signature] = match as RegExpExecArray
    const json = (part: string | undefined) =>
      JSON.parse(Buffer.from(part as string, 'base64url').toString())
    expect(json(head)).toEqual({ typ: 'JWT', alg: 'ES256' })
    expect(json(claims)).toEqual({
      aud: 'https://push.example.com',
      exp: 1_700_000_000 + 43_200,
      sub: 'https://paste.example.com',
    })
    expect(
      verify(
        'sha256',
        Buffer.from(`${head}.${claims}`),
        { key: createPublicKey(vapid.privateKey), dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature as string, 'base64url'),
      ),
    ).toBe(true)
    expect(JSON.parse(decrypt(request.body, ua))).toEqual({ k: 'done' })
  })

  it('asks for a quick delivery when it is urgent, with the key pair and salt it was given', async () => {
    const vapid = await loadVapid(await scratchDir())
    const ua = phone()
    const ephemeral = newEphemeral()
    const salt = new Uint8Array(16).fill(7)
    const request = buildPush(
      vapid,
      ua.sub,
      { k: 'needs' },
      {
        now: 0,
        subject: 'https://paste.example.com',
        urgent: true,
        ephemeral,
        salt,
      },
    )
    expect(request.headers.urgency).toBe('high')
    expect(request.body.subarray(0, 16)).toEqual(salt)
    expect(request.body.subarray(21, 86)).toEqual(ephemeral.publicKey)
  })
})

describe('loadVapid', () => {
  it('makes a key once, keeps it private, and reads the same key back', async () => {
    const dir = await scratchDir()
    const first = await loadVapid(dir)
    expect(fromBase64Url(first.publicKey)).toHaveLength(65)
    expect((await stat(join(dir, 'vapid.json'))).mode & 0o777).toBe(0o600)
    const second = await loadVapid(dir)
    expect(second.publicKey).toBe(first.publicKey)
  })

  it('refuses a file that others can read or that is not a key', async () => {
    const dir = await scratchDir()
    await loadVapid(dir)
    await chmod(join(dir, 'vapid.json'), 0o644)
    await expect(loadVapid(dir)).rejects.toThrow('readable by group or others')
    await writeFile(join(dir, 'vapid.json'), '{"privateKey":{"kty":"RSA"}}')
    await chmod(join(dir, 'vapid.json'), 0o600)
    await expect(loadVapid(dir)).rejects.toThrow('vapid.json is invalid')
  })
})

describe('fetchPost', () => {
  afterEach(() => vi.unstubAllGlobals())
  const request = { url: 'http://127.0.0.1:9/x', headers: { ttl: '1' }, body: new Uint8Array([1]) }

  it('posts the body and answers the status', async () => {
    const fake = vi.fn(async () => new Response(null, { status: 201 }))
    vi.stubGlobal('fetch', fake)
    expect(await fetchPost(request)).toBe(201)
    expect(fake).toHaveBeenCalledWith(
      request.url,
      expect.objectContaining({ method: 'POST', headers: request.headers, redirect: 'error' }),
    )
  })

  it('answers 0 when the push service cannot be reached', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('down')
    })
    expect(await fetchPost(request)).toBe(0)
  })
})
