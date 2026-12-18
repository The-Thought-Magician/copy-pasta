import { approveChallenge, DEFAULT_MODES, laptopTag, toBase64Url } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { makeRig, type Phone } from '../test/rig.ts'
import { decrypt, phone as fakePhone } from '../test/webpush.ts'

const ID = 'AAAAAAAAAAAAAAAAAAAAAA'
const MIN = 60_000

async function ask(phone: Phone, message: Parameters<Phone['sendMessage']>[0]) {
  await phone.sendMessage(message)
  return phone.next()
}

async function setup(options: { push?: boolean; unix?: boolean } = {}) {
  const rig = await makeRig({
    activity: true,
    push: options.push ?? true,
    ...(options.unix ? { system: { os: 'linux', power: [], shells: ['zsh'] } } : {}),
  })
  const phone = await rig.addDevice('My Pixel')
  await phone.ready()
  rig.terminals.terms = [{ id: ID, shell: 'zsh' }]
  return { rig, phone }
}

describe('features', () => {
  it('lists notify and approve only when the laptop has a push key', async () => {
    const on = await setup()
    const list = await ask(on.phone, { t: 'features.get', re: 'f' })
    expect(list).toMatchObject({ t: 'features.info' })
    expect((list as { features: string[] }).features).toEqual(
      expect.arrayContaining(['notify', 'approve']),
    )
    const off = await setup({ push: false })
    const bare = await ask(off.phone, { t: 'features.get', re: 'f' })
    expect((bare as { features: string[] }).features).not.toContain('notify')
    for (const message of [
      { t: 'push.get', re: 'a' },
      { t: 'ask.get', re: 'b' },
      { t: 'ask.begin', re: 'c', id: ID },
    ] as const) {
      expect(await ask(off.phone, message)).toMatchObject({ t: 'error', code: 'unsupported' })
    }
  })
})

describe('approving needs a fresh passkey', () => {
  async function waiting() {
    const rig = await setup()
    await ask(rig.phone, { t: 'ask.get', re: 'a' })
    const job = await rig.rig.agent.ask({ tool: 'Bash', detail: 'x', waitMs: 30 * MIN })
    await rig.phone.next()
    return { ...rig, job }
  }

  it('refuses a plain allow even on an unlocked phone', async () => {
    const { phone, job } = await waiting()
    expect(
      await ask(phone, { t: 'ask.answer', re: 'a', id: job.ask.id, allow: true }),
    ).toMatchObject({
      t: 'error',
      code: 'passkey_required',
    })
    job.cancel()
  })

  it('takes the assertion once, and moves the counter on', async () => {
    const { rig, phone, job } = await waiting()
    await approve(phone, job.ask.id, 'c', 2)
    expect(await phone.next()).toEqual({ t: 'ask.gone', id: job.ask.id })
    expect(await phone.next()).toEqual({ t: 'ok', re: 'c' })
    expect(await job.answer).toBe('allow')
    expect(rig.devices.get(phone.device.id)?.counter).toBe(2)
  })

  it('refuses an assertion without a challenge, or one used before', async () => {
    const { phone, job } = await waiting()
    const assertion = await phone.passkey.assert('AAAA', { counter: 2 })
    expect(
      await ask(phone, { t: 'ask.approve', re: 'a', id: job.ask.id, assertion }),
    ).toMatchObject({ t: 'error', code: 'challenge' })
    const began = await ask(phone, { t: 'ask.begin', re: 'b', id: job.ask.id })
    if (began.t !== 'ask.challenge') throw new Error('no challenge')
    const good = await phone.passkey.assert(
      toBase64Url(await approveChallenge(job.ask.id, began.nonce)),
      { counter: 2 },
    )
    await phone.sendMessage({ t: 'ask.approve', re: 'c', id: job.ask.id, assertion: good })
    await phone.next()
    await phone.next()
    expect(
      await ask(phone, { t: 'ask.approve', re: 'd', id: job.ask.id, assertion: good }),
    ).toMatchObject({ t: 'error', code: 'challenge' })
  })

  it('refuses a challenge made for another question or another nonce, and uses the challenge up', async () => {
    const { phone, job } = await waiting()
    await approve(phone, job.ask.id, 'a', 2, { challengeFor: ID })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'passkey_failed' })
    await approve(phone, job.ask.id, 'b', 3, { nonce: toBase64Url(new Uint8Array(32)) })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'passkey_failed' })
    job.cancel()
  })

  it('refuses a challenge that is too old', async () => {
    const { rig, phone, job } = await waiting()
    const began = await ask(phone, { t: 'ask.begin', re: 'b', id: job.ask.id })
    if (began.t !== 'ask.challenge') throw new Error('no challenge')
    rig.timers.advance(2 * MIN)
    const assertion = await phone.passkey.assert(
      toBase64Url(await approveChallenge(job.ask.id, began.nonce)),
      { counter: 2 },
    )
    expect(
      await ask(phone, { t: 'ask.approve', re: 'c', id: job.ask.id, assertion }),
    ).toMatchObject({ t: 'error', code: 'challenge' })
    job.cancel()
  })

  it('refuses an assertion without user verification, and ends the session after too many failures', async () => {
    const { rig, phone, job } = await waiting()
    for (let n = 0; n < 4; n += 1) {
      await approve(phone, job.ask.id, `a${n}`, 2 + n, { userVerified: false })
      expect(await phone.next()).toMatchObject({ t: 'error', code: 'passkey_failed' })
    }
    await approve(phone, job.ask.id, 'z', 9, { userVerified: false })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'passkey_failed' })
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
    expect(rig.lines).toContain('session.end reason="too many failed unlocks" device="My Pixel"')
    job.cancel()
  })

  it('does not approve when the device is revoked while the assertion is checked', async () => {
    let gate: Promise<void> | undefined
    let reached: () => void = () => undefined
    const arrived = new Promise<void>((resolve) => (reached = resolve))
    let release: () => void = () => undefined
    const rig = await makeRig({
      push: true,
      wrapVerifier: (real) => ({
        ...real,
        authenticate: async (input) => {
          if (gate) {
            reached()
            await gate
          }
          return real.authenticate(input)
        },
      }),
    })
    const phone = await rig.addDevice('My Pixel')
    await phone.ready()
    await ask(phone, { t: 'ask.get', re: 'a' })
    const job = await rig.agent.ask({ tool: 'Bash', detail: 'x', waitMs: 30 * MIN })
    await phone.next()
    gate = new Promise<void>((resolve) => (release = resolve))
    await approve(phone, job.ask.id, 'c', 2)
    await arrived
    await rig.agent.revoke(phone.device.id)
    release()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(await Promise.race([job.answer, Promise.resolve('waiting')])).toBe('waiting')
    job.cancel()
  })

  it('denies with no passkey', async () => {
    const { phone, job } = await waiting()
    await phone.sendMessage({ t: 'ask.answer', re: 'd', id: job.ask.id, allow: false })
    expect(await phone.next()).toEqual({ t: 'ask.gone', id: job.ask.id })
    expect(await phone.next()).toEqual({ t: 'ok', re: 'd' })
    expect(await job.answer).toBe('deny')
  })

  it('refuses a push address that is not a public https one', async () => {
    const rig = await makeRig({ push: true, pushStrict: true })
    const phone = await rig.addDevice('My Pixel')
    await phone.ready()
    const sub = { ...fakePhone().sub, endpoint: 'http://127.0.0.1:9/x' }
    expect(await ask(phone, { t: 'push.set', re: 'a', sub, modes: DEFAULT_MODES })).toMatchObject({
      t: 'error',
      code: 'bad_endpoint',
    })
  })

  it('lists the passkey step among the features', async () => {
    const { phone } = await setup()
    expect(await ask(phone, { t: 'features.get', re: 'f' })).toMatchObject({
      features: expect.arrayContaining(['approve.verify']),
    })
  })
})

describe('locked phone', () => {
  it('is refused every push and ask message', async () => {
    const rig = await makeRig({ push: true })
    const phone = await rig.addDevice()
    await phone.handshake()
    const sub = fakePhone().sub
    for (const message of [
      { t: 'push.get', re: 'a' },
      { t: 'push.set', re: 'b', sub, modes: DEFAULT_MODES },
      { t: 'push.modes', re: 'c', modes: DEFAULT_MODES },
      { t: 'push.off', re: 'd' },
      { t: 'ask.get', re: 'e' },
      { t: 'ask.answer', re: 'f', id: ID, allow: true },
      { t: 'ask.begin', re: 'g', id: ID },
    ] as const) {
      expect(await ask(phone, message)).toMatchObject({ t: 'error', code: 'locked' })
    }
  })
})

describe('notifications', () => {
  it('gives the laptop key after unlock and keeps the subscription of the phone that sent it', async () => {
    const { rig, phone } = await setup()
    expect(await ask(phone, { t: 'push.get', re: 'a' })).toEqual({
      t: 'push.info',
      re: 'a',
      key: rig.vapid.publicKey,
      on: false,
      modes: DEFAULT_MODES,
    })
    const sub = fakePhone().sub
    expect(await ask(phone, { t: 'push.set', re: 'b', sub, modes: DEFAULT_MODES })).toEqual({
      t: 'ok',
      re: 'b',
    })
    expect(rig.pushStore.get(phone.device.id)?.sub).toEqual(sub)
    expect(await ask(phone, { t: 'push.get', re: 'c' })).toMatchObject({ on: true })
    expect(
      await ask(phone, { t: 'push.modes', re: 'd', modes: { ...DEFAULT_MODES, done: 'quiet' } }),
    ).toEqual({ t: 'ok', re: 'd' })
    expect(rig.pushStore.get(phone.device.id)?.modes.done).toBe('quiet')
    expect(await ask(phone, { t: 'push.off', re: 'e' })).toEqual({ t: 'ok', re: 'e' })
    expect(rig.pushStore.ids()).toEqual([])
    expect(rig.activity?.list().map((entry) => `${entry.action} ${entry.detail}`)).toEqual(
      expect.arrayContaining(['notification on', 'notification off']),
    )
  })

  it('refuses kinds for a device that has notifications off', async () => {
    const { phone } = await setup()
    expect(await ask(phone, { t: 'push.modes', re: 'a', modes: DEFAULT_MODES })).toMatchObject({
      t: 'error',
      code: 'not_on',
    })
  })

  it('does not log turning them off when they were not on', async () => {
    const { rig, phone } = await setup()
    await ask(phone, { t: 'push.off', re: 'a' })
    expect(rig.activity?.list().some((entry) => entry.action === 'notification')).toBe(false)
  })

  it('does not count the key request as use of the phone', async () => {
    const { rig, phone } = await setup()
    rig.timers.advance(14 * MIN)
    await ask(phone, { t: 'push.get', re: 'a' })
    rig.timers.advance(2 * MIN)
    expect(await phone.next()).toMatchObject({ t: 'state', unlocked: false })
    expect(await ask(phone, { t: 'push.get', re: 'b' })).toMatchObject({
      t: 'error',
      code: 'locked',
    })
  })

  it('sends a push from the laptop to a device that turned it on, and drops a revoked device', async () => {
    const { rig, phone } = await setup()
    const ua = fakePhone()
    await ask(phone, { t: 'push.set', re: 'a', sub: ua.sub, modes: DEFAULT_MODES })
    expect(await rig.agent.notify('done', { id: ID })).toBe(1)
    expect(JSON.parse(decrypt(rig.pushed[0]?.body as Uint8Array, ua))).toEqual({
      k: 'done',
      host: 'laptop',
      laptop: await laptopTag(rig.identity.publicKey),
      term: ID,
      label: 'zsh 1',
      quiet: false,
    })
    await rig.agent.revoke(phone.device.id)
    expect(rig.pushStore.ids()).toEqual([])
  })

  it('calls the Unix shell shell on Linux and macOS, as the phone does', async () => {
    const { rig } = await setup({ unix: true })
    const job = await rig.agent.ask({ tool: 'Bash', detail: '', ref: { id: ID }, waitMs: MIN })
    expect(job.ask.label).toBe('shell 1')
    job.cancel()
  })

  it('still revokes a device when its push file cannot be written', async () => {
    const { rig, phone } = await setup()
    await ask(phone, { t: 'push.set', re: 'a', sub: fakePhone().sub, modes: DEFAULT_MODES })
    rig.pushStore.remove = async () => {
      throw new Error('disk full')
    }
    expect(await rig.agent.revoke(phone.device.id)).toBe(true)
    expect(rig.published.some((p) => p.conn === phone.key && p.message.event === 'close')).toBe(
      true,
    )
    expect(rig.lines.some((line) => line.startsWith('push.failed'))).toBe(true)
  })

  it('refuses to push on a laptop without a push key', async () => {
    const { rig } = await setup({ push: false })
    await expect(rig.agent.notify('done')).rejects.toThrow('not set up')
    await expect(rig.agent.ask({ tool: 'Bash', detail: '', waitMs: 1 })).rejects.toThrow(
      'not set up',
    )
  })
})

// Begins an Approve and answers the laptop's challenge with a fresh passkey assertion.
async function approve(
  phone: Phone,
  id: string,
  re: string,
  counter: number,
  options: { nonce?: string; challengeFor?: string; userVerified?: boolean } = {},
) {
  const began = await ask(phone, { t: 'ask.begin', re: `${re}b`, id })
  if (began.t !== 'ask.challenge') throw new Error('no challenge')
  const challenge = toBase64Url(
    await approveChallenge(options.challengeFor ?? id, options.nonce ?? began.nonce),
  )
  await phone.sendMessage({
    t: 'ask.approve',
    re,
    id,
    assertion: await phone.passkey.assert(challenge, {
      counter,
      ...(options.userVerified === undefined ? {} : { userVerified: options.userVerified }),
    }),
  })
}

describe('approvals', () => {
  it('lists waiting questions, tells a watching phone about new ones, and takes an answer', async () => {
    const { rig, phone } = await setup()
    expect(await ask(phone, { t: 'ask.get', re: 'a' })).toEqual({
      t: 'ask.list',
      re: 'a',
      asks: [],
    })
    const job = await rig.agent.ask({
      tool: 'Bash',
      detail: 'rm -rf x',
      ref: { id: ID },
      waitMs: 5 * MIN,
    })
    const seen = await phone.next()
    expect(seen).toEqual({
      t: 'ask.new',
      ask: {
        id: job.ask.id,
        tool: 'Bash',
        detail: 'rm -rf x',
        term: ID,
        label: 'zsh 1',
        at: rig.timers.now(),
      },
    })
    const list = await ask(phone, { t: 'ask.get', re: 'b' })
    expect(list).toMatchObject({ t: 'ask.list', asks: [{ id: job.ask.id }] })
    await approve(phone, job.ask.id, 'c', 2)
    expect(await job.answer).toBe('allow')
    expect(rig.activity?.list().map((entry) => `${entry.action} ${entry.detail}`)).toContain(
      'approval approved zsh 1',
    )
    expect(JSON.stringify(rig.activity?.list())).not.toContain('rm -rf')
  })

  it('logs a denial, and tells the phone that a question went away', async () => {
    const { rig, phone } = await setup()
    await ask(phone, { t: 'ask.get', re: 'a' })
    const job = await rig.agent.ask({ tool: 'Edit', detail: '', waitMs: 5 * MIN })
    await phone.next()
    await phone.sendMessage({ t: 'ask.answer', re: 'b', id: job.ask.id, allow: false })
    expect(await phone.next()).toEqual({ t: 'ask.gone', id: job.ask.id })
    expect(await phone.next()).toEqual({ t: 'ok', re: 'b' })
    expect(await job.answer).toBe('deny')
    expect(rig.activity?.list().map((entry) => `${entry.action} ${entry.detail}`)).toContain(
      'approval denied',
    )
  })

  it('refuses an answer for a question that is gone', async () => {
    const { phone } = await setup()
    expect(await ask(phone, { t: 'ask.answer', re: 'a', id: ID, allow: false })).toMatchObject({
      t: 'error',
      code: 'gone',
    })
    expect(await ask(phone, { t: 'ask.begin', re: 'b', id: ID })).toMatchObject({
      t: 'error',
      code: 'gone',
    })
  })

  it('answers none after the wait and tells the phone it went away', async () => {
    const { rig, phone } = await setup()
    await ask(phone, { t: 'ask.get', re: 'a' })
    const job = await rig.agent.ask({ tool: 'Bash', detail: '', waitMs: MIN })
    await phone.next()
    rig.timers.advance(MIN)
    expect(await job.answer).toBe('none')
    expect(await phone.next()).toEqual({ t: 'ask.gone', id: job.ask.id })
  })

  it('pushes the tool name to a device that wants it, with the ask id and no command', async () => {
    const { rig, phone } = await setup()
    const ua = fakePhone()
    await ask(phone, { t: 'push.set', re: 'a', sub: ua.sub, modes: DEFAULT_MODES })
    const job = await rig.agent.ask({ tool: 'Bash', detail: 'echo secret', waitMs: MIN })
    await vi_waitFor(() => rig.pushed.length === 1)
    const payload = JSON.parse(decrypt(rig.pushed[0]?.body as Uint8Array, ua))
    expect(payload).toMatchObject({ k: 'needs', tool: 'Bash', ask: job.ask.id })
    expect(JSON.stringify(payload)).not.toContain('secret')
    job.cancel()
  })

  it('tells nothing to a phone that did not ask, so that an older phone never gets a message it does not know', async () => {
    const { rig } = await setup()
    const before = rig.published.length
    const job = await rig.agent.ask({ tool: 'Bash', detail: '', waitMs: MIN })
    job.cancel()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(rig.published.slice(before)).toEqual([])
  })

  it('stops telling a phone about questions once it is locked', async () => {
    const { rig, phone } = await setup()
    await ask(phone, { t: 'ask.get', re: 'a' })
    await phone.sendMessage({ t: 'lock' })
    await phone.next()
    const before = rig.published.length
    const job = await rig.agent.ask({ tool: 'Bash', detail: '', waitMs: MIN })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(rig.published.slice(before)).toEqual([])
    job.cancel()
  })

  it('does not hold more than eight questions', async () => {
    const { rig } = await setup()
    const jobs = await Promise.all(
      Array.from({ length: 8 }, () => rig.agent.ask({ tool: 'Bash', detail: '', waitMs: MIN })),
    )
    await expect(rig.agent.ask({ tool: 'Bash', detail: '', waitMs: MIN })).rejects.toThrow(
      'too many',
    )
    for (const job of jobs) job.cancel()
  })
})

async function vi_waitFor(check: () => boolean): Promise<void> {
  for (let turn = 0; turn < 100 && !check(); turn++)
    await new Promise((resolve) => setTimeout(resolve, 5))
  if (!check()) throw new Error('timed out')
}
