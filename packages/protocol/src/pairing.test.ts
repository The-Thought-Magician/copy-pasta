import { describe, expect, it } from 'vitest'
import {
  fromBase64Url,
  fromUtf8,
  lengthPrefixed,
  randomBytes,
  randomId,
  sha256,
  toBase64Url,
  utf8,
} from './bytes.ts'
import { ProtocolError } from './errors.ts'
import { registration } from './fixtures.ts'
import { generateIdentity } from './keys.ts'
import {
  agentPairing,
  encodeOffer,
  type Offer,
  pairChallenge,
  pairCode,
  parseOffer,
  phonePairing,
} from './pairing.ts'

const now = 1_700_000_000_000
const ORIGIN = 'https://paste.example.com'

async function makeOffer(over: Partial<Offer> = {}): Promise<Offer> {
  const agent = await generateIdentity()
  return {
    id: randomId(),
    agentKey: agent.publicKey,
    secret: randomBytes(32),
    token: 'eyJzdWIiOiJwYWlyOmEifQ.abcDEF-_',
    exp: now + 300_000,
    ...over,
  }
}

async function request() {
  const device = await generateIdentity()
  return { deviceKey: device.publicKey, name: 'My phone', passkey: registration }
}

async function derive(
  offer: Offer,
  label: string,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', offer.secret, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: utf8(offer.id), info: utf8(label) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  )
}

async function rawBox(offer: Offer, label: string, json: string): Promise<string> {
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: new Uint8Array(12) },
    await derive(offer, label, 'encrypt'),
    utf8(json),
  )
  return toBase64Url(new Uint8Array(ct))
}

describe('offer', () => {
  it('encodes to the origin with the offer in the fragment', async () => {
    const offer = await makeOffer()
    const url = encodeOffer(ORIGIN, offer)
    expect(url.startsWith(`${ORIGIN}/#pair=`)).toBe(true)
    const json = JSON.parse(fromUtf8(fromBase64Url(url.slice(`${ORIGIN}/#pair=`.length))))
    expect(json).toEqual({
      v: 1,
      id: offer.id,
      agentKey: toBase64Url(offer.agentKey),
      secret: toBase64Url(offer.secret),
      token: offer.token,
      exp: offer.exp,
    })
  })

  it('round-trips through the URL and through the bare code', async () => {
    const offer = await makeOffer()
    const url = encodeOffer(ORIGIN, offer)
    expect(parseOffer(url, now)).toEqual(offer)
    expect(parseOffer(url.slice(url.indexOf('#pair=') + 6), now)).toEqual(offer)
    expect(parseOffer(`  ${url}\n`, now)).toEqual(offer)
  })

  it('normalises the origin and refuses non-web origins', async () => {
    const offer = await makeOffer()
    expect(encodeOffer('https://paste.example.com/some/path?q=1', offer)).toBe(
      encodeOffer(ORIGIN, offer),
    )
    expect(
      encodeOffer('http://localhost:5173', offer).startsWith('http://localhost:5173/#pair='),
    ).toBe(true)
    expect(() => encodeOffer('ftp://example.com', offer)).toThrow(ProtocolError)
    expect(() => encodeOffer('not a url', offer)).toThrow(ProtocolError)
  })

  it('is valid until exp and expired at exp', async () => {
    const offer = await makeOffer({ exp: now + 1000 })
    const url = encodeOffer(ORIGIN, offer)
    expect(parseOffer(url, now + 999).exp).toBe(now + 1000)
    expect(() => parseOffer(url, now + 1000)).toThrow(ProtocolError)
    expect(() => parseOffer(url, now + 5000)).toThrow(ProtocolError)
  })

  it('rejects bad input without echoing it', async () => {
    const offer = await makeOffer()
    const good = {
      v: 1,
      id: offer.id,
      agentKey: toBase64Url(offer.agentKey),
      secret: toBase64Url(offer.secret),
      token: offer.token,
      exp: offer.exp,
    }
    const code = (o: unknown) => toBase64Url(utf8(JSON.stringify(o)))
    const bad = [
      '',
      'nonsense!!',
      `${ORIGIN}/#pair=`,
      `${ORIGIN}/#pair=${toBase64Url(utf8('not json'))}`,
      `${ORIGIN}/#pair=${toBase64Url(new Uint8Array([0xff]))}`,
      code({ ...good, v: 2 }),
      code({ ...good, extra: 1 }),
      code({ ...good, id: 'short' }),
      code({ ...good, agentKey: toBase64Url(new Uint8Array(64)) }),
      code({ ...good, secret: toBase64Url(new Uint8Array(31)) }),
      code({ ...good, secret: toBase64Url(new Uint8Array(33)) }),
      code({ ...good, token: 'has space' }),
      code({ ...good, token: '' }),
      code({ ...good, exp: 'soon' }),
      code({ ...good, exp: 1.5 }),
      code([good]),
      `${ORIGIN}/#pair=${'A'.repeat(4097)}`,
    ]
    for (const text of bad) {
      expect(() => parseOffer(text, now)).toThrow(ProtocolError)
    }
    try {
      parseOffer(code({ ...good, secret: 'topsecret' }), now)
    } catch (e) {
      expect((e as Error).message).not.toContain('topsecret')
    }
  })
})

describe('pairChallenge and pairCode', () => {
  it('are 32 bytes and a 6-digit string, stable for equal input', async () => {
    const offer = await makeOffer()
    const device = (await generateIdentity()).publicKey
    const challenge = await pairChallenge(offer.id, offer.agentKey, device)
    expect(challenge).toHaveLength(32)
    expect(await pairChallenge(offer.id, offer.agentKey, device)).toEqual(challenge)
    expect(await pairCode(offer.id, offer.agentKey, device)).toMatch(/^\d{6}$/)
  })

  it('bind the pairing id, the agent key and the device key', async () => {
    const offer = await makeOffer()
    const other = await makeOffer()
    const device = (await generateIdentity()).publicKey
    const device2 = (await generateIdentity()).publicKey
    const base = await pairChallenge(offer.id, offer.agentKey, device)
    for (const changed of [
      await pairChallenge(other.id, offer.agentKey, device),
      await pairChallenge(offer.id, other.agentKey, device),
      await pairChallenge(offer.id, offer.agentKey, device2),
    ]) {
      expect(changed).not.toEqual(base)
    }
    const code = await pairCode(offer.id, offer.agentKey, device)
    const codes = await Promise.all([
      pairCode(other.id, offer.agentKey, device),
      pairCode(offer.id, other.agentKey, device),
      pairCode(offer.id, offer.agentKey, device2),
    ])
    expect(codes.some((c) => c !== code)).toBe(true)
  })

  it('derives the code from SHA-256 with its own domain label', async () => {
    const offer = await makeOffer()
    const device = (await generateIdentity()).publicKey
    const digest = await sha256(
      lengthPrefixed(utf8('copypasta pair code v1'), utf8(offer.id), offer.agentKey, device),
    )
    const expected = String(new DataView(digest.buffer).getUint32(0) % 1_000_000).padStart(6, '0')
    expect(await pairCode(offer.id, offer.agentKey, device)).toBe(expected)
    expect(await pairChallenge(offer.id, offer.agentKey, device)).not.toEqual(digest)
  })

  it('always have six digits, including leading zeros', async () => {
    const agentKey = (await generateIdentity()).publicKey
    const device = (await generateIdentity()).publicKey
    let leading: string | undefined
    for (let i = 0; i < 400 && leading === undefined; i++) {
      const code = await pairCode(`id-${i}`, agentKey, device)
      expect(code).toHaveLength(6)
      expect(code).toMatch(/^\d{6}$/)
      if (code.startsWith('0')) leading = code
    }
    expect(leading).toMatch(/^0\d{5}$/)
  })
})

describe('pairing messages', () => {
  it('carry a request to the agent and a reply back', async () => {
    const offer = await makeOffer()
    const phone = await phonePairing(offer)
    const agent = await agentPairing(offer)
    const req = await request()
    const msg = await phone.request(req)
    expect(msg).toEqual({ t: 'pair', box: expect.any(String) })
    const got = await agent.accept(JSON.parse(JSON.stringify(msg)))
    expect(got).toEqual(req)

    const ok = { ok: true, deviceId: 'dev_1', token: 'tok.en' } as const
    const reply = await agent.reply(ok)
    expect(reply).toEqual({ t: 'paired', box: expect.any(String) })
    expect(await phone.accept(JSON.parse(JSON.stringify(reply)))).toEqual(ok)
  })

  it('carry a refusal', async () => {
    const offer = await makeOffer()
    const phone = await phonePairing(offer)
    const agent = await agentPairing(offer)
    await agent.accept(await phone.request(await request()))
    expect(await phone.accept(await agent.reply({ ok: false }))).toEqual({ ok: false })
  })

  it('uses the HKDF keys and zero nonce from the contract', async () => {
    const offer = await makeOffer()
    const phone = await phonePairing(offer)
    const agent = await agentPairing(offer)
    const msg = await phone.request(await request())
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(12) },
      await derive(offer, 'copypasta pair phone v1', 'decrypt'),
      fromBase64Url(msg.box),
    )
    expect(JSON.parse(fromUtf8(new Uint8Array(plain))).name).toBe('My phone')
    await agent.accept(msg)
    const reply = await agent.reply({ ok: false })
    const back = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(12) },
      await derive(offer, 'copypasta pair agent v1', 'decrypt'),
      fromBase64Url(reply.box),
    )
    expect(JSON.parse(fromUtf8(new Uint8Array(back)))).toEqual({ ok: false })
  })

  it('fail with the wrong secret or the wrong pairing id', async () => {
    const offer = await makeOffer()
    const msg = await (await phonePairing(offer)).request(await request())
    for (const wrong of [
      { ...offer, secret: randomBytes(32) },
      { ...offer, id: randomId() },
    ]) {
      await expect((await agentPairing(wrong)).accept(msg)).rejects.toThrow(ProtocolError)
    }
  })

  it('fail when the box was altered', async () => {
    const offer = await makeOffer()
    const msg = await (await phonePairing(offer)).request(await request())
    const raw = fromBase64Url(msg.box)
    const agent = await agentPairing(offer)
    for (const i of [0, 1, 20, raw.length - 17, raw.length - 1]) {
      const copy = new Uint8Array(raw)
      copy[i] = (copy[i] ?? 0) ^ 1
      await expect(agent.accept({ t: 'pair', box: toBase64Url(copy) })).rejects.toThrow(
        ProtocolError,
      )
    }
    await expect(agent.accept({ t: 'pair', box: toBase64Url(raw.subarray(1)) })).rejects.toThrow(
      ProtocolError,
    )
    expect(await agent.accept(msg)).toMatchObject({ name: 'My phone' })
  })

  it('do not accept a box sealed for the other direction', async () => {
    const offer = await makeOffer()
    const phone = await phonePairing(offer)
    const agent = await agentPairing(offer)
    const msg = await phone.request(await request())
    await expect(phone.accept({ t: 'paired', box: msg.box })).rejects.toThrow(ProtocolError)
    await agent.accept(msg)
    const reply = await agent.reply({ ok: false })
    await expect(agent.accept({ t: 'pair', box: reply.box })).rejects.toThrow(ProtocolError)
  })

  it('reject wrong message shapes', async () => {
    const offer = await makeOffer()
    const phone = await phonePairing(offer)
    const agent = await agentPairing(offer)
    const bad = [
      null,
      'x',
      {},
      { t: 'pair' },
      { t: 'pair', box: 5 },
      { t: 'paired', box: 'AAAA' },
      { t: 'pair', box: 'AAAA', extra: 1 },
      { t: 'pair', box: '' },
    ]
    for (const message of bad) {
      await expect(agent.accept(message)).rejects.toThrow(ProtocolError)
    }
    await expect(phone.accept({ t: 'pair', box: 'AAAA' })).rejects.toThrow(ProtocolError)
  })

  it('refuse to seal twice with the same key', async () => {
    const offer = await makeOffer()
    const phone = await phonePairing(offer)
    const agent = await agentPairing(offer)
    await phone.request(await request())
    await expect(phone.request(await request())).rejects.toThrow(ProtocolError)
    await agent.reply({ ok: false })
    await expect(agent.reply({ ok: false })).rejects.toThrow(ProtocolError)
  })

  it('accept only one valid request per offer', async () => {
    const offer = await makeOffer()
    const agent = await agentPairing(offer)
    const msg = await (await phonePairing(offer)).request(await request())
    await agent.accept(msg)
    await expect(agent.accept(msg)).rejects.toThrow(ProtocolError)
  })

  it('refuse to seal an invalid request or reply', async () => {
    const offer = await makeOffer()
    const req = await request()
    for (const bad of [
      { ...req, name: '' },
      { ...req, name: 'x'.repeat(65) },
      { ...req, name: 'evil\u001b[2J' },
      { ...req, name: 'rtl‮' },
      { ...req, deviceKey: new Uint8Array(64) },
    ]) {
      await expect((await phonePairing(offer)).request(bad)).rejects.toThrow(ProtocolError)
    }
    await expect(
      (await phonePairing(offer)).request({ ...req, name: 'x'.repeat(64) }),
    ).resolves.toBeDefined()
    await expect(
      (await agentPairing(offer)).reply({ ok: true, deviceId: 'bad id', token: 't' }),
    ).rejects.toThrow(ProtocolError)
  })

  it('reject a correctly sealed request with invalid content', async () => {
    const offer = await makeOffer()
    const req = await request()
    const good = { deviceKey: toBase64Url(req.deviceKey), name: 'p', passkey: registration }
    const ones = new Uint8Array(65).fill(1)
    ones[0] = 4
    const bad = [
      'not json',
      '[]',
      JSON.stringify({ ...good, extra: 1 }),
      JSON.stringify({ ...good, name: '\u0007' }),
      JSON.stringify({ ...good, passkey: { id: 'x' } }),
      JSON.stringify({ ...good, deviceKey: toBase64Url(ones) }),
      JSON.stringify({ ...good, deviceKey: toBase64Url(new Uint8Array(33)) }),
    ]
    for (const json of bad) {
      const box = await rawBox(offer, 'copypasta pair phone v1', json)
      await expect((await agentPairing(offer)).accept({ t: 'pair', box })).rejects.toThrow(
        ProtocolError,
      )
    }
    const box = await rawBox(offer, 'copypasta pair phone v1', JSON.stringify(good))
    expect(await (await agentPairing(offer)).accept({ t: 'pair', box })).toMatchObject({
      name: 'p',
    })
  })

  it('reject a correctly sealed reply with invalid content', async () => {
    const offer = await makeOffer()
    for (const json of ['nope', '{"ok":true}', '{"ok":false,"x":1}', '{"ok":"yes"}']) {
      const box = await rawBox(offer, 'copypasta pair agent v1', json)
      await expect((await phonePairing(offer)).accept({ t: 'paired', box })).rejects.toThrow(
        ProtocolError,
      )
    }
  })

  it('never put the secret or the name in an error', async () => {
    const offer = await makeOffer()
    const msg = await (await phonePairing(offer)).request(await request())
    const err = await (await agentPairing({ ...offer, secret: randomBytes(32) }))
      .accept(msg)
      .catch((e: unknown) => e)
    expect((err as Error).message).not.toContain('My phone')
    expect((err as Error).message).not.toContain(toBase64Url(offer.secret))
  })
})
