import { DEFAULT_MODES } from '@copy-pasta/protocol'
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
    ] as const) {
      expect(await ask(off.phone, message)).toMatchObject({ t: 'error', code: 'unsupported' })
    }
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
    await phone.sendMessage({ t: 'ask.answer', re: 'c', id: job.ask.id, allow: true })
    expect(await phone.next()).toEqual({ t: 'ask.gone', id: job.ask.id })
    expect(await phone.next()).toEqual({ t: 'ok', re: 'c' })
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
    expect(await ask(phone, { t: 'ask.answer', re: 'a', id: ID, allow: true })).toMatchObject({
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
