import { describe, expect, it } from 'vitest'
import { bytesEqual, utf8 } from './bytes.ts'
import { type Channel, createChannel } from './channel.ts'
import { ProtocolError } from './errors.ts'
import { decodeFrame, encodeControlFrame } from './frame.ts'
import { MAX_FRAME, MAX_PLAINTEXT } from './limits.ts'

function aesKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
}

async function pair(): Promise<{ a: Channel; b: Channel; ab: CryptoKey; ba: CryptoKey }> {
  const ab = await aesKey()
  const ba = await aesKey()
  return { a: createChannel(ab, ba), b: createChannel(ba, ab), ab, ba }
}

async function expectClosed(channel: Channel): Promise<void> {
  await expect(channel.seal(utf8('x'))).rejects.toThrow(ProtocolError)
  await expect(channel.open(new Uint8Array(40))).rejects.toThrow(ProtocolError)
}

describe('seal and open', () => {
  it('carry messages in both directions, including an empty one', async () => {
    const { a, b } = await pair()
    for (const text of ['one', '', 'three ✓']) {
      expect(await b.open(await a.seal(utf8(text)))).toEqual(utf8(text))
      expect(await a.open(await b.seal(utf8(text)))).toEqual(utf8(text))
    }
  })

  it('make frames of kind 1 with counters 0, 1, 2 and a 16-byte tag', async () => {
    const { a } = await pair()
    for (let n = 0; n < 3; n++) {
      const frame = await a.seal(utf8('hello'))
      expect(frame).toHaveLength(1 + 8 + 5 + 16)
      expect(decodeFrame(frame)).toMatchObject({ kind: 1, counter: BigInt(n) })
    }
  })

  it('use the counter as the last 8 bytes of the nonce and as additional data', async () => {
    const { a, ab } = await pair()
    await a.seal(utf8('skip'))
    const frame = await a.seal(utf8('payload'))
    const iv = new Uint8Array(12)
    iv[11] = 1
    const aad = new Uint8Array(8)
    aad[7] = 1
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad },
      ab,
      frame.subarray(9),
    )
    expect(new Uint8Array(plain)).toEqual(utf8('payload'))
  })

  it('never produce the same ciphertext twice for the same plaintext', async () => {
    const { a } = await pair()
    const one = await a.seal(utf8('same'))
    const two = await a.seal(utf8('same'))
    expect(bytesEqual(one.subarray(9), two.subarray(9))).toBe(false)
  })

  it('do not change the plaintext they are given', async () => {
    const { a } = await pair()
    const data = utf8('keep me')
    await a.seal(data)
    expect(data).toEqual(utf8('keep me'))
  })

  it('accept a plaintext that makes a 300 KiB frame and refuse one byte more', async () => {
    const { a, b } = await pair()
    const frame = await a.seal(new Uint8Array(MAX_PLAINTEXT).fill(7))
    expect(frame).toHaveLength(MAX_FRAME)
    expect((await b.open(frame)).length).toBe(MAX_PLAINTEXT)
    await expect(a.seal(new Uint8Array(MAX_PLAINTEXT + 1))).rejects.toThrow(ProtocolError)
    await expectClosed(a)
  })
})

describe('failures close the channel', () => {
  it('rejects a replayed frame', async () => {
    const { a, b } = await pair()
    const frame = await a.seal(utf8('once'))
    await b.open(frame)
    await expect(b.open(frame)).rejects.toThrow(ProtocolError)
    await expectClosed(b)
  })

  it('rejects a skipped frame', async () => {
    const { a, b } = await pair()
    await a.seal(utf8('lost'))
    const second = await a.seal(utf8('arrives'))
    await expect(b.open(second)).rejects.toThrow(ProtocolError)
    await expectClosed(b)
  })

  it('rejects reordered frames', async () => {
    const { a, b } = await pair()
    const first = await a.seal(utf8('first'))
    const second = await a.seal(utf8('second'))
    await expect(b.open(second)).rejects.toThrow(ProtocolError)
    await expect(b.open(first)).rejects.toThrow(ProtocolError)
  })

  it('rejects a flipped bit anywhere after the kind byte', async () => {
    const probe = await pair()
    const length = (await probe.a.seal(utf8('hello world'))).length
    for (let i = 1; i < length; i++) {
      const { a, b } = await pair()
      const frame = new Uint8Array(await a.seal(utf8('hello world')))
      frame[i] = (frame[i] ?? 0) ^ 0x01
      await expect(b.open(frame)).rejects.toThrow(ProtocolError)
      await expectClosed(b)
    }
  })

  it('rejects a frame with the kind byte changed', async () => {
    const { a, b } = await pair()
    const frame = new Uint8Array(await a.seal(utf8('hello')))
    frame[0] = 0
    await expect(b.open(frame)).rejects.toThrow(ProtocolError)
  })

  it('rejects a control frame, a short frame and an oversized frame', async () => {
    for (const bad of [
      encodeControlFrame({ t: 'hello' }),
      new Uint8Array(0),
      new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2]),
      new Uint8Array(MAX_FRAME + 1),
    ]) {
      const { b } = await pair()
      await expect(b.open(bad)).rejects.toThrow(ProtocolError)
      await expectClosed(b)
    }
  })

  it('rejects a frame this side sealed itself (wrong direction)', async () => {
    const { a, b } = await pair()
    const mine = await a.seal(utf8('echo'))
    await expect(a.open(mine)).rejects.toThrow(ProtocolError)
    await expectClosed(a)
    expect(await b.open(mine)).toEqual(utf8('echo'))
  })

  it('rejects frames from a different session', async () => {
    const one = await pair()
    const two = await pair()
    await expect(two.b.open(await one.a.seal(utf8('x')))).rejects.toThrow(ProtocolError)
  })

  it('stops sealing after an open failure and stops opening after a seal failure', async () => {
    const { a, b } = await pair()
    const good = await a.seal(utf8('fine'))
    await expect(b.open(new Uint8Array(40))).rejects.toThrow(ProtocolError)
    await expect(b.seal(utf8('late'))).rejects.toThrow(ProtocolError)
    await expect(b.open(good)).rejects.toThrow(ProtocolError)
  })

  it('closes when the key cannot encrypt', async () => {
    const key = await aesKey()
    const decryptOnly = await crypto.subtle.importKey(
      'raw',
      await crypto.subtle.exportKey('raw', key),
      'AES-GCM',
      false,
      ['decrypt'],
    )
    const channel = createChannel(decryptOnly, key)
    await expect(channel.seal(utf8('x'))).rejects.toThrow(ProtocolError)
    await expectClosed(channel)
  })

  it('uses fixed error text that never contains the data', async () => {
    const { a, b } = await pair()
    const frame = new Uint8Array(await a.seal(utf8('top secret clipboard')))
    frame[12] = (frame[12] ?? 0) ^ 1
    const err = await b.open(frame).catch((e: unknown) => e)
    expect((err as Error).message).not.toContain('secret')
    expect((err as Error).message).not.toContain('clipboard')
  })
})

describe('concurrent calls', () => {
  it('seal in call order', async () => {
    const { a, b } = await pair()
    const sizes = [200_000, 1, 50_000, 0, 120_000, 3, 9, 70_000]
    const frames = await Promise.all(sizes.map((n) => a.seal(new Uint8Array(n).fill(n % 251))))
    frames.forEach((frame, i) => {
      expect(decodeFrame(frame)).toMatchObject({ counter: BigInt(i) })
    })
    for (const [i, frame] of frames.entries()) {
      expect(await b.open(frame)).toEqual(new Uint8Array(sizes[i] ?? 0).fill((sizes[i] ?? 0) % 251))
    }
  })

  it('open in call order', async () => {
    const { a, b } = await pair()
    const texts = ['a', 'bb', 'ccc', 'dddd', 'eeeee']
    const frames = await Promise.all(texts.map((t) => a.seal(utf8(t))))
    const opened = await Promise.all(frames.map((f) => b.open(f)))
    expect(opened).toEqual(texts.map((t) => utf8(t)))
  })

  it('seal and open at the same time without interfering', async () => {
    const { a, b } = await pair()
    const incoming = await b.seal(utf8('from b'))
    const [frame, plain] = await Promise.all([a.seal(utf8('from a')), a.open(incoming)])
    expect(plain).toEqual(utf8('from b'))
    expect(await b.open(frame)).toEqual(utf8('from a'))
  })

  it('fail every queued call once one fails', async () => {
    const { a, b } = await pair()
    const first = await a.seal(utf8('1'))
    const second = await a.seal(utf8('2'))
    const results = await Promise.allSettled([b.open(second), b.open(first), b.open(first)])
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected', 'rejected'])
    await expectClosed(b)
  })
})
