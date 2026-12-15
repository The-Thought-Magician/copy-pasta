import {
  generateIdentity,
  type Identity,
  type PairMessage,
  pairCode,
  parseOffer,
  phonePairing,
  verifyToken,
} from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { FakeTimers } from '../test/fakes.ts'
import { attemptPairing } from '../test/phone.ts'
import { scratchDir } from '../test/scratch.ts'
import { makeLogger } from './log.ts'
import { createPairing, type PairIo, TOKEN_TTL_MS } from './pairing.ts'
import { type DeviceStore, openDevices } from './store.ts'
import { webauthn } from './webauthn.ts'

const ORIGIN = 'https://paste.example.com'
const RP_ID = 'paste.example.com'
const SECRET = 'r'.repeat(40)
const where = { origin: ORIGIN, rpId: RP_ID }
const MIN = 60_000

type Shown = { url: string; code: string; expiresAt: number }

async function setup(options: { devices?: DeviceStore } = {}) {
  const identity: Identity = await generateIdentity()
  const devices = options.devices ?? (await openDevices(await scratchDir()))
  const timers = new FakeTimers()
  const lines: string[] = []
  let ids = 0
  const pairing = createPairing({
    identity,
    config: { origin: ORIGIN, relaySecret: SECRET },
    rpId: RP_ID,
    devices,
    verifier: webauthn,
    timers,
    log: makeLogger((line) => lines.push(line)),
    newId: () => `${'A'.repeat(21)}${'AQgwAQgw'[ids++]}`,
  })
  const shown: Shown[] = []
  const asked: { name: string; code: string }[] = []
  let answer: Promise<boolean> | boolean = true
  const io: PairIo = {
    show: (offer) => shown.push(offer),
    confirm: async (info) => {
      asked.push(info)
      return answer
    },
  }
  return {
    identity,
    devices,
    timers,
    lines,
    pairing,
    io,
    shown,
    asked,
    answer(value: Promise<boolean> | boolean) {
      answer = value
    },
    offer: () => {
      const first = shown[0]
      if (!first) throw new Error('nothing shown')
      return parseOffer(first.url, timers.now())
    },
  }
}

const alive = () => true

async function asked(env: { asked: unknown[] }): Promise<void> {
  for (let turn = 0; turn < 500 && env.asked.length === 0; turn++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}
const DEVICE = `${'A'.repeat(21)}Q`

describe('pairing offer', () => {
  it('shows a url and a bare code that expire in 5 minutes', async () => {
    const env = await setup()
    await env.pairing.begin(env.io)
    const [shown] = env.shown
    expect(shown?.url.startsWith(`${ORIGIN}/#pair=`)).toBe(true)
    expect(shown?.url.endsWith(shown.code)).toBe(true)
    expect(shown?.expiresAt).toBe(env.timers.now() + 5 * MIN)
    const offer = env.offer()
    expect(offer.agentKey).toEqual(env.identity.publicKey)
    expect(offer.secret).toHaveLength(32)
    expect(parseOffer(shown?.code ?? '', env.timers.now()).id).toBe(offer.id)
    const claims = await verifyToken(SECRET, offer.token, env.timers.now())
    expect(claims).toEqual({ sub: `pair:${offer.id}`, exp: offer.exp })
  })

  it('makes a different offer each time', async () => {
    const env = await setup()
    const first = await env.pairing.begin(env.io)
    const a = env.offer()
    first.cancel()
    await env.pairing.begin(env.io)
    const b = parseOffer(env.shown[1]?.url ?? '', env.timers.now())
    expect(a.id).not.toBe(b.id)
    expect(a.secret).not.toEqual(b.secret)
  })

  it('allows one waiting offer at a time', async () => {
    const env = await setup()
    const first = await env.pairing.begin(env.io)
    await expect(env.pairing.begin(env.io)).rejects.toThrow('a pairing is already waiting')
    first.cancel()
    await expect(env.pairing.begin(env.io)).resolves.toBeDefined()
  })

  it('allows only one offer even when two start at once', async () => {
    const env = await setup()
    const results = await Promise.allSettled([env.pairing.begin(env.io), env.pairing.begin(env.io)])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
  })

  it('knows the offer id only while it is waiting', async () => {
    const env = await setup()
    const job = await env.pairing.begin(env.io)
    const { id } = env.offer()
    expect(env.pairing.accepts(id)).toBe(true)
    expect(env.pairing.accepts('other')).toBe(false)
    job.cancel()
    expect(env.pairing.accepts(id)).toBe(false)
  })

  it('stops accepting after 5 minutes and reports it', async () => {
    const env = await setup()
    const job = await env.pairing.begin(env.io)
    const { id } = env.offer()
    env.timers.advance(5 * MIN)
    expect(await job.result).toEqual({ ok: false, reason: 'expired' })
    expect(env.pairing.accepts(id)).toBe(false)
  })

  it('stops accepting at the expiry time even before the timer fires', async () => {
    const env = await setup()
    await env.pairing.begin(env.io)
    const { id } = env.offer()
    env.timers.time += 5 * MIN
    expect(env.pairing.accepts(id)).toBe(false)
  })

  it('reports a cancel', async () => {
    const env = await setup()
    const job = await env.pairing.begin(env.io)
    job.cancel()
    job.cancel()
    expect(await job.result).toEqual({ ok: false, reason: 'cancelled' })
    expect(env.timers.pending).toBe(0)
  })
})

describe('pairing a phone', () => {
  it('saves the device only after the owner says yes, then returns a 90 day token', async () => {
    const env = await setup()
    const job = await env.pairing.begin(env.io)
    const offer = env.offer()
    const phone = await attemptPairing(offer, where)
    const reply = await env.pairing.request(offer.id, phone.message, alive)
    expect(env.asked).toEqual([
      {
        name: 'My Pixel',
        code: await pairCode(offer.id, offer.agentKey, phone.identity.publicKey),
      },
    ])
    const accepted = await phone.accept(reply)
    expect(accepted).toEqual({ ok: true, deviceId: DEVICE, token: expect.any(String) })
    if (!accepted.ok) throw new Error('not accepted')
    const claims = await verifyToken(SECRET, accepted.token, env.timers.now())
    expect(claims).toEqual({ sub: `device:${DEVICE}`, exp: env.timers.now() + TOKEN_TTL_MS })
    expect(TOKEN_TTL_MS).toBe(90 * 24 * 60 * MIN)
    const saved = env.devices.get(DEVICE)
    expect(saved).toMatchObject({
      id: DEVICE,
      name: 'My Pixel',
      credentialId: phone.passkey.credentialId,
      counter: 0,
      addedAt: env.timers.now(),
    })
    expect(saved?.credentialPublicKey.length).toBeGreaterThan(20)
    expect(saved?.deviceKey.length).toBeGreaterThan(20)
    expect(await job.result).toEqual({ ok: true, name: 'My Pixel', deviceId: DEVICE })
    expect(env.pairing.accepts(offer.id)).toBe(false)
    expect(env.lines).toEqual(['pair.accepted device="My Pixel"'])
  })

  it('works only once: the same offer cannot be used again', async () => {
    const env = await setup()
    await env.pairing.begin(env.io)
    const offer = env.offer()
    const first = await attemptPairing(offer, where)
    await env.pairing.request(offer.id, first.message, alive)
    const second = await attemptPairing(offer, where, { name: 'Intruder' })
    expect(await env.pairing.request(offer.id, second.message, alive)).toBeUndefined()
    expect(env.devices.list()).toHaveLength(1)
  })

  it('saves nothing and says no when the owner refuses', async () => {
    const env = await setup()
    env.answer(false)
    const job = await env.pairing.begin(env.io)
    const offer = env.offer()
    const phone = await attemptPairing(offer, where)
    const reply = await env.pairing.request(offer.id, phone.message, alive)
    expect(await phone.accept(reply)).toEqual({ ok: false })
    expect(env.devices.list()).toEqual([])
    expect(await job.result).toEqual({ ok: false, reason: 'refused' })
    expect(env.pairing.accepts(offer.id)).toBe(false)
  })

  it.each([
    [
      'a challenge for another device',
      { challenge: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
    ],
    ['another origin', { ceremony: { origin: 'https://evil.example' } }],
    ['another rp id', { ceremony: { rpId: 'evil.example' } }],
    ['no user verification', { ceremony: { userVerified: false } }],
    ['the wrong ceremony type', { ceremony: { type: 'webauthn.get' } }],
    ['an attestation that does not verify', { ceremony: { forgedAttestation: true } }],
  ])('does not even ask the owner when the passkey has %s', async (_name, options) => {
    const env = await setup()
    const job = await env.pairing.begin(env.io)
    const offer = env.offer()
    const phone = await attemptPairing(offer, where, options)
    const reply = await env.pairing.request(offer.id, phone.message, alive)
    expect(await phone.accept(reply)).toEqual({ ok: false })
    expect(env.asked).toEqual([])
    expect(env.devices.list()).toEqual([])
    expect(await job.result).toEqual({ ok: false, reason: 'passkey' })
  })

  it('saves nothing when the phone disconnects before the owner answers', async () => {
    const env = await setup()
    const job = await env.pairing.begin(env.io)
    const offer = env.offer()
    const phone = await attemptPairing(offer, where)
    const reply = await env.pairing.request(offer.id, phone.message, () => false)
    expect(await phone.accept(reply)).toEqual({ ok: false })
    expect(env.devices.list()).toEqual([])
    expect(await job.result).toEqual({ ok: false, reason: 'phone disconnected' })
  })

  it('treats the offer expiring while the owner decides as a no', async () => {
    const env = await setup()
    env.answer(new Promise(() => undefined))
    const job = await env.pairing.begin(env.io)
    const offer = env.offer()
    const phone = await attemptPairing(offer, where)
    const pending = env.pairing.request(offer.id, phone.message, alive)
    await asked(env)
    env.timers.advance(5 * MIN)
    expect(await phone.accept(await pending)).toEqual({ ok: false })
    expect(await job.result).toEqual({ ok: false, reason: 'expired' })
    expect(env.devices.list()).toEqual([])
  })

  it('treats a failing prompt as a no', async () => {
    const env = await setup()
    env.io.confirm = async () => {
      throw new Error('terminal closed')
    }
    const job = await env.pairing.begin(env.io)
    const offer = env.offer()
    const phone = await attemptPairing(offer, where)
    expect(await phone.accept(await env.pairing.request(offer.id, phone.message, alive))).toEqual({
      ok: false,
    })
    expect(await job.result).toEqual({ ok: false, reason: 'refused' })
  })

  it('answers no and logs only a code when saving the device fails', async () => {
    const devices = await openDevices(await scratchDir())
    const failing: DeviceStore = {
      ...devices,
      add: async () => {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      },
    }
    const env = await setup({ devices: failing })
    const job = await env.pairing.begin(env.io)
    const offer = env.offer()
    const phone = await attemptPairing(offer, where)
    expect(await phone.accept(await env.pairing.request(offer.id, phone.message, alive))).toEqual({
      ok: false,
    })
    expect(await job.result).toEqual({ ok: false, reason: 'error' })
    expect(env.lines).toEqual(['pair.failed code=ENOSPC'])
  })

  it('ignores a message that is not for this offer and keeps waiting', async () => {
    const env = await setup()
    const job = await env.pairing.begin(env.io)
    const offer = env.offer()
    const phone = await attemptPairing(offer, where)
    expect(await env.pairing.request('other', phone.message, alive)).toBeUndefined()
    expect(await env.pairing.request(offer.id, { t: 'pair', box: 'AAAA' }, alive)).toBeUndefined()
    expect(await env.pairing.request(offer.id, 'nonsense', alive)).toBeUndefined()
    const wrongSecret = await phonePairing({ ...offer, secret: new Uint8Array(32) })
    const forged: PairMessage = await wrongSecret.request({
      deviceKey: phone.identity.publicKey,
      name: 'x',
      passkey: await phone.passkey.register('x'),
    })
    expect(await env.pairing.request(offer.id, forged, alive)).toBeUndefined()
    expect(env.pairing.accepts(offer.id)).toBe(true)
    const reply = await env.pairing.request(offer.id, phone.message, alive)
    expect((await phone.accept(reply)).ok).toBe(true)
    expect((await job.result).ok).toBe(true)
  })

  it('pairs a retry with the same code after an earlier attempt never arrived', async () => {
    const env = await setup()
    const job = await env.pairing.begin(env.io)
    const offer = env.offer()
    const lost = await attemptPairing(offer, where)
    const retry = await attemptPairing(offer, where)
    expect(retry.message.salt).not.toBe(lost.message.salt)
    const reply = await env.pairing.request(offer.id, retry.message, alive)
    expect((await retry.accept(reply)).ok).toBe(true)
    expect((await job.result).ok).toBe(true)
  })

  it('refuses a request when nothing is waiting or the offer ran out', async () => {
    const env = await setup()
    const job = await env.pairing.begin(env.io)
    const offer = env.offer()
    const phone = await attemptPairing(offer, where)
    env.timers.time += 5 * MIN
    expect(await env.pairing.request(offer.id, phone.message, alive)).toBeUndefined()
    job.cancel()
    expect(await env.pairing.request(offer.id, phone.message, alive)).toBeUndefined()
  })

  it('does not let a second request in while the first waits for the owner', async () => {
    const env = await setup()
    let release: (yes: boolean) => void = () => undefined
    env.answer(new Promise<boolean>((resolve) => (release = resolve)))
    await env.pairing.begin(env.io)
    const offer = env.offer()
    const first = await attemptPairing(offer, where)
    const second = await attemptPairing(offer, where, { name: 'Intruder' })
    const pending = env.pairing.request(offer.id, first.message, alive)
    await asked(env)
    expect(await env.pairing.request(offer.id, second.message, alive)).toBeUndefined()
    release(true)
    expect((await first.accept(await pending)).ok).toBe(true)
    expect(env.devices.list().map((d) => d.name)).toEqual(['My Pixel'])
  })
})
