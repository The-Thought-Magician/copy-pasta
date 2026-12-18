import { generateIdentity, type Identity, pairChallenge, toBase64Url } from '@copy-pasta/protocol'
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import { FakePairAgent, newOffer } from '../../test/fake-pair-agent.ts'
import { registration } from '../../test/fixtures.ts'
import { FakeScheduler } from '../../test/scheduler.ts'
import { until } from '../../test/until.ts'
import { openStore } from '../storage.ts'
import { startPairing } from './pairing.ts'
import { PasskeyError } from './passkey.ts'

const NOW = 1_000_000

async function setup(
  options: {
    exp?: number
    text?: (text: string) => string
    identity?: () => Promise<Identity>
  } = {},
) {
  const { offer, text } = await newOffer(options.exp ?? NOW + 300_000)
  const agent = new FakePairAgent(offer)
  const store = openStore(new IDBFactory())
  const scheduler = new FakeScheduler()
  const passkeys = { register: vi.fn(async () => structuredClone(registration)) }
  const onCode = vi.fn()
  const run = () =>
    startPairing(options.text ? options.text(text) : text, {
      now: () => NOW,
      open: agent.open,
      passkeys,
      store,
      schedule: scheduler.schedule,
      origin: 'https://paste.example.com',
      deviceName: 'My phone',
      generateIdentity: options.identity ?? (() => generateIdentity()),
      onCode,
    })
  return { agent, store, scheduler, passkeys, onCode, offer, text, run }
}

describe('startPairing', () => {
  it('makes a key and passkey, shows the check code, waits, and stores the result', async () => {
    const s = await setup()
    const pairing = s.run()
    await until(() => s.onCode.mock.calls.length === 1)
    await until(() => s.agent.code !== undefined)
    expect(s.onCode).toHaveBeenCalledWith(s.agent.code)
    expect(s.agent.token).toBe('pair-token')
    expect(s.agent.request?.name).toBe('My phone')
    expect(s.agent.request?.passkey).toEqual(registration)
    const challenge = await pairChallenge(
      s.offer.id,
      s.offer.agentKey,
      s.agent.request?.deviceKey ?? new Uint8Array(),
    )
    expect(s.passkeys.register).toHaveBeenCalledWith(challenge, 'My phone')

    await s.agent.reply({ ok: true, deviceId: 'dev9', token: 'device-token' })
    expect(await pairing.done).toEqual({ ok: true })
    const saved = (await s.store.list()).laptops[0]?.credentials
    expect(saved).toMatchObject({
      deviceId: 'dev9',
      token: 'device-token',
      credentialId: registration.id,
    })
    expect(toBase64Url(saved?.agentKey ?? new Uint8Array())).toBe(toBase64Url(s.offer.agentKey))
    expect(toBase64Url(saved?.devicePublicKey ?? new Uint8Array())).toBe(
      toBase64Url(s.agent.request?.deviceKey ?? new Uint8Array()),
    )
    expect(saved?.deviceKey.extractable).toBe(false)
    expect(s.agent.closed).toBe(true)
    expect(s.scheduler.pending).toEqual([])
  })

  it('refuses a link made for another address, and a link with a broken address is judged by its code', async () => {
    const other = await setup({
      text: (text) => text.replace('paste.example.com', 'other.example.org'),
    })
    expect(await other.run().done).toEqual({ ok: false, reason: 'elsewhere' })
    expect(other.passkeys.register).not.toHaveBeenCalled()
    const broken = await setup({ text: (text) => `not a url${text.slice(text.indexOf('#pair='))}` })
    const pairing = broken.run()
    await until(() => broken.agent.code !== undefined)
    await broken.agent.reply({ ok: true, deviceId: 'd', token: 't' })
    expect(await pairing.done).toEqual({ ok: true })
  })

  it('adds a second laptop without removing the first', async () => {
    const first = await setup()
    const one = first.run()
    await until(() => first.agent.code !== undefined)
    await first.agent.reply({ ok: true, deviceId: 'd1', token: 't1' })
    await one.done
    const second = await setup()
    const store = first.store
    const two = startPairing(second.text, {
      now: () => NOW,
      open: second.agent.open,
      passkeys: second.passkeys,
      store,
      schedule: second.scheduler.schedule,
      origin: 'https://paste.example.com',
      deviceName: 'My phone',
      generateIdentity: () => generateIdentity(),
      onCode: second.onCode,
    })
    await until(() => second.agent.code !== undefined)
    await second.agent.reply({ ok: true, deviceId: 'd2', token: 't2' })
    expect(await two.done).toEqual({ ok: true })
    const { laptops, selected } = await store.list()
    expect(laptops.map((l) => l.credentials.deviceId)).toEqual(['d1', 'd2'])
    expect(selected).toBe(laptops[1]?.id)
  })

  it('accepts the bare code as well as the link', async () => {
    const s = await setup({ text: (text) => text.slice(text.indexOf('#pair=') + 6) })
    const pairing = s.run()
    await until(() => s.agent.code !== undefined)
    await s.agent.reply({ ok: true, deviceId: 'd', token: 't' })
    expect(await pairing.done).toEqual({ ok: true })
  })

  it('reports a refusal and stores nothing', async () => {
    const s = await setup()
    const pairing = s.run()
    await until(() => s.agent.code !== undefined)
    await s.agent.reply({ ok: false })
    expect(await pairing.done).toEqual({ ok: false, reason: 'refused' })
    expect((await s.store.list()).laptops).toEqual([])
    expect(s.agent.closed).toBe(true)
  })

  it('reports an unreadable code without touching the network', async () => {
    const s = await setup({ text: () => 'not a code' })
    expect(await s.run().done).toEqual({ ok: false, reason: 'invalid' })
    expect(s.agent.opens).toBe(0)
    expect(s.passkeys.register).not.toHaveBeenCalled()
  })

  it('reports a code that has already expired', async () => {
    const s = await setup({ exp: NOW - 1 })
    expect(await s.run().done).toEqual({ ok: false, reason: 'expired' })
    expect(s.agent.opens).toBe(0)
  })

  it('reports expiry when the laptop does not answer before the code runs out', async () => {
    const s = await setup()
    const pairing = s.run()
    await until(() => s.agent.code !== undefined)
    expect(s.scheduler.pending.map((job) => job.ms)).toEqual([300_000])
    s.scheduler.fire()
    expect(await pairing.done).toEqual({ ok: false, reason: 'expired' })
    expect(s.agent.closed).toBe(true)
  })

  it.each([
    ['cancelled', 'passkey-cancelled'],
    ['unsupported', 'unsupported'],
    ['failed', 'passkey-failed'],
  ] as const)('maps a %s passkey to %s', async (kind, reason) => {
    const s = await setup()
    s.passkeys.register.mockRejectedValueOnce(new PasskeyError(kind))
    expect(await s.run().done).toEqual({ ok: false, reason })
    expect(s.agent.opens).toBe(0)
    expect(s.onCode).not.toHaveBeenCalled()
  })

  it('reports an unexpected passkey error as a passkey failure', async () => {
    const s = await setup()
    s.passkeys.register.mockRejectedValueOnce(new Error('x'))
    expect(await s.run().done).toEqual({ ok: false, reason: 'passkey-failed' })
  })

  it('reports an unexpected failure while preparing', async () => {
    const s = await setup({ identity: () => Promise.reject(new Error('no crypto')) })
    expect(await s.run().done).toEqual({ ok: false, reason: 'failed' })
  })

  it('says the laptop is offline on close code 4404', async () => {
    const s = await setup()
    s.agent.failOpen = 4404
    expect(await s.run().done).toEqual({ ok: false, reason: 'offline' })
  })

  it('reports any other close before a reply as a connection failure', async () => {
    const s = await setup()
    s.agent.failOpen = 1006
    expect(await s.run().done).toEqual({ ok: false, reason: 'connection' })
  })

  it('finishes a reply that is still being stored when the laptop closes the connection', async () => {
    const s = await setup()
    const pairing = s.run()
    await until(() => s.agent.code !== undefined)
    await s.agent.reply({ ok: true, deviceId: 'dev9', token: 'device-token' })
    s.agent.handlers?.onClose(4410)
    expect(await pairing.done).toEqual({ ok: true })
    expect((await s.store.list()).laptops[0]?.credentials?.deviceId).toBe('dev9')
  })

  it.each([
    ['unreadable JSON', new Uint8Array([0, 123])],
    ['an encrypted data frame', new Uint8Array(30).fill(1, 0, 1)],
  ])('reports %s as a failure', async (_name, bytes) => {
    const s = await setup()
    const pairing = s.run()
    await until(() => s.agent.code !== undefined)
    s.agent.handlers?.onMessage(bytes)
    expect(await pairing.done).toEqual({ ok: false, reason: 'failed' })
  })

  it('lets the user cancel while waiting', async () => {
    const s = await setup()
    const pairing = s.run()
    await until(() => s.agent.code !== undefined)
    pairing.cancel()
    expect(await pairing.done).toEqual({ ok: false, reason: 'cancelled' })
    expect(s.agent.closed).toBe(true)
    expect(s.scheduler.pending).toEqual([])
  })

  it('lets the user cancel during the passkey prompt and then ignores the result', async () => {
    const s = await setup()
    let release: (() => void) | undefined
    s.passkeys.register.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(structuredClone(registration))
        }),
    )
    const pairing = s.run()
    await until(() => release !== undefined)
    pairing.cancel()
    expect(await pairing.done).toEqual({ ok: false, reason: 'cancelled' })
    release?.()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(s.agent.opens).toBe(0)
  })

  it('ignores a second outcome', async () => {
    const s = await setup()
    const pairing = s.run()
    await until(() => s.agent.code !== undefined)
    await s.agent.reply({ ok: false })
    await pairing.done
    pairing.cancel()
    expect(await pairing.done).toEqual({ ok: false, reason: 'refused' })
  })

  it('reports a store that cannot be written', async () => {
    const s = await setup()
    vi.spyOn(s.store, 'save').mockRejectedValueOnce(new Error('full'))
    const pairing = s.run()
    await until(() => s.agent.code !== undefined)
    await s.agent.reply({ ok: true, deviceId: 'd', token: 't' })
    expect(await pairing.done).toEqual({ ok: false, reason: 'storage' })
  })
})
