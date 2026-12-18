import {
  type AgentMessage,
  approveChallenge,
  approveSessionChallenge,
  ruleChallenge,
  toBase64Url,
} from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { makeRig, type Phone } from '../test/rig.ts'

const ID = 'AAAAAAAAAAAAAAAAAAAAAA'
const OTHER = 'BBBBBBBBBBBBBBBBBBBBBB'
const MIN = 60_000

async function setup(options: Parameters<typeof makeRig>[0] = {}) {
  const rig = await makeRig({ activity: true, push: true, rules: [], ...options })
  const phone = await rig.addDevice('My Pixel')
  await phone.ready()
  rig.terminals.terms = [{ id: ID, shell: 'zsh' }]
  let counter = 1
  const next = () => ++counter
  // The message that answers `re`, with whatever was sent on its own before it.
  const seen: AgentMessage[] = []
  async function reply(re: string): Promise<AgentMessage> {
    for (let turn = 0; turn < 50; turn++) {
      const message = (await phone.next()) as AgentMessage
      if ('re' in message && message.re === re) return message
      seen.push(message)
    }
    throw new Error(`no answer to ${re}`)
  }
  async function send(message: Parameters<Phone['sendMessage']>[0]) {
    await phone.sendMessage(message)
    return reply((message as { re: string }).re)
  }
  async function addRule(
    rule: string,
    re = 'r',
    options: { signed?: string; nonce?: string; userVerified?: boolean } = {},
  ) {
    const began = await send({ t: 'rule.begin', re: `${re}b`, rule })
    if (began.t !== 'rule.challenge') return began
    const challenge = toBase64Url(
      await ruleChallenge(options.signed ?? rule, options.nonce ?? began.nonce),
    )
    return send({
      t: 'rule.add',
      re,
      rule,
      assertion: await phone.passkey.assert(challenge, {
        counter: next(),
        ...(options.userVerified === undefined ? {} : { userVerified: options.userVerified }),
      }),
    })
  }
  return { rig, phone, send, addRule, next, reply, seen }
}

describe('features', () => {
  it('lists the rules, session rules, history and where, only with a push key', async () => {
    const on = await setup()
    expect(await on.send({ t: 'features.get', re: 'f' })).toMatchObject({
      features: expect.arrayContaining([
        'approve.rules',
        'approve.sessions',
        'approve.history',
        'approve.session',
        'approve.where',
      ]),
    })
    const off = await setup({ push: false })
    for (const message of [
      { t: 'rules.get', re: 'a' },
      { t: 'claude.get', re: 'b' },
      { t: 'answers.get', re: 'c' },
      { t: 'ask.where', re: 'd' },
      { t: 'rule.begin', re: 'e', rule: 'Read' },
      { t: 'rule.remove', re: 'f', rule: 'Read' },
      { t: 'rule.revoke', re: 'g', id: ID },
    ] as const) {
      expect(await off.send(message)).toMatchObject({ t: 'error', code: 'unsupported' })
    }
  })

  it('refuses every message while the phone is locked', async () => {
    const rig = await makeRig({ push: true })
    const phone = await rig.addDevice()
    await phone.handshake()
    for (const message of [
      { t: 'rules.get', re: 'a' },
      { t: 'rule.begin', re: 'b', rule: 'Read' },
      { t: 'claude.get', re: 'c' },
    ] as const) {
      await phone.sendMessage(message)
      expect(await phone.next()).toMatchObject({ t: 'error', code: 'locked' })
    }
  })
})

describe('adding a default rule', () => {
  it('needs a passkey check made for that rule, and the laptop lists it', async () => {
    const { rig, seen, send, addRule } = await setup()
    expect(await send({ t: 'rules.get', re: 'a' })).toEqual({
      t: 'rules.list',
      re: 'a',
      defaults: [],
      sessions: [],
    })
    expect(await addRule('Bash:git status', 'b')).toEqual({ t: 'ok', re: 'b' })
    expect(rig.approveRules.list()).toEqual(['Bash: git status'])
    // The list is sent again, unasked, after the change.
    expect(seen).toContainEqual({
      t: 'rules.list',
      defaults: ['Bash: git status'],
      sessions: [],
    })
    const log = JSON.stringify(rig.activity?.list())
    expect(log).toContain('rule added Bash')
    expect(log).not.toContain('git status')
  })

  it('refuses a passkey check made for another rule, or another nonce', async () => {
    const { rig, addRule } = await setup()
    expect(await addRule('Read', 'a', { signed: 'Bash' })).toMatchObject({
      code: 'passkey_failed',
    })
    expect(await addRule('Read', 'b', { nonce: toBase64Url(new Uint8Array(32)) })).toMatchObject({
      code: 'passkey_failed',
    })
    expect(rig.approveRules.list()).toEqual([])
  })

  it('does not take an assertion for an Approve as the passkey check of a rule', async () => {
    const { rig, phone, send, next } = await setup()
    await send({ t: 'ask.get', re: 'g' })
    const job = await rig.agent.ask({ tool: 'Bash', detail: 'x', waitMs: 30 * MIN })
    const began = await send({ t: 'rule.begin', re: 'b', rule: 'Bash' })
    if (began.t !== 'rule.challenge') throw new Error('no challenge')
    const assertion = await phone.passkey.assert(
      toBase64Url(await approveChallenge(job.ask.id, began.nonce)),
      { counter: next() },
    )
    expect(await send({ t: 'rule.add', re: 'a', rule: 'Bash', assertion })).toMatchObject({
      code: 'passkey_failed',
    })
    job.cancel()
  })

  it('refuses without a challenge, an old one, a used one, a bad rule and a full list', async () => {
    const { rig, phone, send, addRule, next } = await setup()
    const assertion = await phone.passkey.assert('AAAA', { counter: next() })
    expect(await send({ t: 'rule.add', re: 'a', rule: 'Read', assertion })).toMatchObject({
      code: 'challenge',
    })
    const began = await send({ t: 'rule.begin', re: 'b', rule: 'Read' })
    if (began.t !== 'rule.challenge') throw new Error('no challenge')
    rig.timers.advance(2 * MIN)
    const late = await phone.passkey.assert(toBase64Url(await ruleChallenge('Read', began.nonce)), {
      counter: next(),
    })
    expect(await send({ t: 'rule.add', re: 'c', rule: 'Read', assertion: late })).toMatchObject({
      code: 'challenge',
    })
    expect(await addRule('Bash: a; b', 'd')).toMatchObject({ code: 'bad_rule' })
    const bad = await phone.passkey.assert('AAAA', { counter: next() })
    expect(await send({ t: 'rule.add', re: 'e', rule: 'Bash: a|b', assertion: bad })).toMatchObject(
      { code: 'bad_rule' },
    )
    for (let n = 0; n < 50; n++) await rig.approveRules.set(`T${n}`)
    expect(await addRule('More', 'f')).toMatchObject({ code: 'rule_failed' })
  })

  it('ends the session after too many failed passkey checks', async () => {
    const { phone, addRule } = await setup()
    for (let n = 0; n < 5; n++) {
      expect(await addRule('Read', `a${n}`, { userVerified: false })).toMatchObject({
        code: 'passkey_failed',
      })
    }
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
  })
})

describe('removing a default rule', () => {
  it('needs only the unlocked session', async () => {
    const { rig, send } = await setup()
    await rig.approveRules.set('Read')
    expect(await send({ t: 'rule.remove', re: 'a', rule: ' Read ' })).toEqual({ t: 'ok', re: 'a' })
    expect(rig.approveRules.list()).toEqual([])
    expect(await send({ t: 'rule.remove', re: 'b', rule: 'Read' })).toMatchObject({ code: 'gone' })
    expect(await send({ t: 'rule.remove', re: 'c', rule: 'Bash: a; b' })).toMatchObject({
      code: 'gone',
    })
  })
})

describe('a hook that meets a rule', () => {
  const ask = (rig: Awaited<ReturnType<typeof setup>>['rig'], input: object = {}) =>
    rig.agent.ask({
      tool: 'Bash',
      detail: 'secret detail',
      ref: { id: ID },
      waitMs: 30 * MIN,
      ...input,
    })

  it('is answered allow at once, without the phone or a push, and logged without the command', async () => {
    const { rig, send } = await setup({ rules: ['Bash: git status', 'Read'] })
    await send({ t: 'ask.get', re: 'g' })
    const job = await ask(rig, { command: 'git status -s' })
    expect(await job.answer).toBe('allow')
    job.cancel()
    expect(rig.pushed).toHaveLength(0)
    expect(
      rig.lines.some((line) => line.startsWith('approve.by_rule tool=Bash term="zsh 1"')),
    ).toBe(true)
    expect(rig.lines.join('\n')).not.toContain('git status')
    expect(rig.approveHistory.list()).toEqual([
      { at: expect.any(Number), tool: 'Bash', label: 'zsh 1', allow: true, by: 'default rule' },
    ])
    expect(JSON.stringify(rig.approveHistory.list())).not.toContain('git')
  })

  it('still waits for a command that is not covered, and for a chained one', async () => {
    const { rig } = await setup({ rules: ['Bash: git status'] })
    for (const command of ['git statusx', 'git status; rm -rf ~', 'git status && x', 'ls']) {
      const job = await ask(rig, { command })
      expect(rig.agent && (await Promise.race([job.answer, 'waiting']))).toBe('waiting')
      job.cancel()
    }
  })

  it('waits when the hook is not in a copy-pasta terminal, and for another tool', async () => {
    const { rig } = await setup({ rules: ['Read'] })
    const none = await rig.agent.ask({ tool: 'Read', detail: '', waitMs: MIN })
    expect(await Promise.race([none.answer, 'waiting'])).toBe('waiting')
    none.cancel()
    const gone = await rig.agent.ask({ tool: 'Read', detail: '', ref: { id: OTHER }, waitMs: MIN })
    expect(await Promise.race([gone.answer, 'waiting'])).toBe('waiting')
    gone.cancel()
    const write = await ask(rig, { tool: 'Write' })
    expect(await Promise.race([write.answer, 'waiting'])).toBe('waiting')
    write.cancel()
  })

  it('judges a path rule on the resolved path', async () => {
    const { rig } = await setup({ rules: ['Edit: ~/code/app'] })
    const inside = await ask(rig, { tool: 'Edit', path: '/home/me/code/app/a.ts' })
    expect(await inside.answer).toBe('allow')
    const out = await ask(rig, { tool: 'Edit', path: '/home/me/code/app/../../.ssh/id' })
    expect(await Promise.race([out.answer, 'waiting'])).toBe('waiting')
    out.cancel()
  })

  it('ignores a rule file entry that was changed to something that cannot match', async () => {
    const { rig } = await setup({ rules: ['Bash: a; b', 'Bash'] })
    const job = await ask(rig, { command: 'a; b' })
    expect(await Promise.race([job.answer, 'waiting'])).toBe('waiting')
    job.cancel()
  })
})

describe('allowing a tool in a terminal until it ends', () => {
  async function waiting(options: Parameters<typeof makeRig>[0] = {}, origin: object = {}) {
    const all = await setup(options)
    await all.send({ t: 'ask.get', re: 'g' })
    await all.send({ t: 'rules.get', re: 'rg' })
    const job = await all.rig.agent.ask({
      tool: 'Bash',
      detail: 'x',
      ref: { id: ID },
      waitMs: 30 * MIN,
      ...origin,
    })
    return { ...all, job }
  }

  async function session(
    all: Awaited<ReturnType<typeof waiting>>,
    id: string,
    re: string,
    options: { challengeFor?: 'approve' } = {},
  ) {
    const began = await all.send({ t: 'ask.begin', re: `${re}b`, id })
    if (began.t !== 'ask.challenge') throw new Error('no challenge')
    const challenge =
      options.challengeFor === 'approve'
        ? await approveChallenge(id, began.nonce)
        : await approveSessionChallenge(id, began.nonce)
    return all.send({
      t: 'ask.session',
      re,
      id,
      assertion: await all.phone.passkey.assert(toBase64Url(challenge), { counter: all.next() }),
    })
  }

  it('answers this question and the next one of that tool, in that terminal only', async () => {
    const all = await waiting()
    expect(await session(all, all.job.ask.id, 's')).toEqual({ t: 'ok', re: 's' })
    expect(await all.job.answer).toBe('allow')
    const again = await all.rig.agent.ask({
      tool: 'Bash',
      detail: 'y',
      ref: { id: ID },
      waitMs: MIN,
    })
    expect(await again.answer).toBe('allow')
    expect(all.rig.lines.some((line) => line.startsWith('approve.by_session_rule tool=Bash'))).toBe(
      true,
    )
    const other = await all.rig.agent.ask({
      tool: 'Edit',
      detail: 'y',
      ref: { id: ID },
      waitMs: MIN,
    })
    expect(await Promise.race([other.answer, 'waiting'])).toBe('waiting')
    other.cancel()
    const list = await all.send({ t: 'rules.get', re: 'l' })
    expect(list).toMatchObject({
      sessions: [{ tool: 'Bash', terminal: ID, label: 'zsh 1' }],
    })
    expect(all.rig.approveHistory.list().map((item) => item.by)).toEqual([
      'My Pixel',
      'session rule',
    ])
  })

  it('does not take an Approve assertion', async () => {
    const all = await waiting()
    expect(await session(all, all.job.ask.id, 's', { challengeFor: 'approve' })).toMatchObject({
      code: 'passkey_failed',
    })
    all.job.cancel()
  })

  it('is revoked with the Revoke button, and ends with the terminal', async () => {
    const all = await waiting()
    await session(all, all.job.ask.id, 's')
    const list = await all.send({ t: 'rules.get', re: 'l' })
    const id = (list as Extract<AgentMessage, { t: 'rules.list' }>).sessions[0]?.id ?? ''
    expect(await all.send({ t: 'rule.revoke', re: 'v', id })).toEqual({ t: 'ok', re: 'v' })
    expect(await all.send({ t: 'rule.revoke', re: 'w', id })).toMatchObject({ code: 'gone' })
    const asked = await all.rig.agent.ask({
      tool: 'Bash',
      detail: 'y',
      ref: { id: ID },
      waitMs: MIN,
    })
    expect(await Promise.race([asked.answer, 'waiting'])).toBe('waiting')
    asked.cancel()
    // A new one, then the terminal closes.
    const job = await all.rig.agent.ask({ tool: 'Bash', detail: 'z', ref: { id: ID }, waitMs: MIN })
    await session(all, job.ask.id, 't')
    all.rig.terminals.terms = []
    all.rig.agent.terminalsChanged()
    expect(await all.send({ t: 'rules.get', re: 'm' })).toMatchObject({ sessions: [] })
    all.rig.terminals.terms = [{ id: ID, shell: 'zsh' }]
    const after = await all.rig.agent.ask({
      tool: 'Bash',
      detail: 'y',
      ref: { id: ID },
      waitMs: MIN,
    })
    expect(await Promise.race([after.answer, 'waiting'])).toBe('waiting')
    after.cancel()
  })

  it('is kept for one Claude Code session when the hook names it', async () => {
    const all = await waiting({}, { session: 'one' })
    await session(all, all.job.ask.id, 's')
    const same = await all.rig.agent.ask({
      tool: 'Bash',
      detail: '',
      ref: { id: ID },
      waitMs: MIN,
      session: 'one',
    })
    expect(await same.answer).toBe('allow')
    for (const session of [undefined, 'two']) {
      const other = await all.rig.agent.ask({
        tool: 'Bash',
        detail: '',
        ref: { id: ID },
        waitMs: MIN,
        ...(session ? { session } : {}),
      })
      expect(await Promise.race([other.answer, 'waiting'])).toBe('waiting')
      other.cancel()
    }
  })

  it('needs a terminal, a waiting question and a fresh challenge', async () => {
    const all = await setup()
    await all.send({ t: 'ask.get', re: 'g' })
    const bare = await all.rig.agent.ask({ tool: 'Bash', detail: 'x', waitMs: MIN })
    const began = await all.send({ t: 'ask.begin', re: 'b', id: bare.ask.id })
    if (began.t !== 'ask.challenge') throw new Error('no challenge')
    const assertion = await all.phone.passkey.assert(
      toBase64Url(await approveSessionChallenge(bare.ask.id, began.nonce)),
      { counter: all.next() },
    )
    expect(await all.send({ t: 'ask.session', re: 'a', id: bare.ask.id, assertion })).toMatchObject(
      { code: 'no_terminal' },
    )
    expect(await all.send({ t: 'ask.session', re: 'c', id: bare.ask.id, assertion })).toMatchObject(
      {
        code: 'challenge',
      },
    )
    bare.cancel()
    const began2 = await all.send({ t: 'ask.begin', re: 'd', id: ID }).catch(() => undefined)
    expect(began2).toMatchObject({ code: 'gone' })
    // A challenge for a question that went away.
    const job = await all.rig.agent.ask({ tool: 'Bash', detail: 'x', ref: { id: ID }, waitMs: MIN })
    const again = await all.send({ t: 'ask.begin', re: 'e', id: job.ask.id })
    if (again.t !== 'ask.challenge') throw new Error('no challenge')
    job.cancel()
    expect(await all.send({ t: 'ask.session', re: 'f', id: job.ask.id, assertion })).toMatchObject({
      code: 'gone',
    })
  })

  it('stops at too many session rules', async () => {
    const all = await waiting()
    for (let n = 0; n < 64; n++) {
      const job = await all.rig.agent.ask({
        tool: `T${n}`,
        detail: '',
        ref: { id: ID },
        waitMs: MIN,
      })
      expect(await session(all, job.ask.id, `s${n}`)).toEqual({ t: 'ok', re: `s${n}` })
    }
    expect(await session(all, all.job.ask.id, 'x')).toMatchObject({ code: 'too_many' })
    all.job.cancel()
  })
})

describe('the lists on the Approvals page', () => {
  it('shows each Claude session by its state and drops it when the terminal ends', async () => {
    const { rig, send, phone } = await setup()
    expect(await send({ t: 'claude.get', re: 'a' })).toEqual({
      t: 'claude.list',
      re: 'a',
      sessions: [],
    })
    await rig.agent.notify('needs', { id: ID })
    expect(await phone.next()).toMatchObject({
      t: 'claude.list',
      sessions: [{ terminal: ID, label: 'zsh 1', state: 'waiting' }],
    })
    await rig.agent.notify('done', { id: ID })
    expect(await phone.next()).toMatchObject({ sessions: [{ state: 'done' }] })
    // A command notice and a terminal that is not ours change nothing.
    await rig.agent.notify('command', { id: ID })
    await rig.agent.notify('needs', { id: OTHER })
    const job = await rig.agent.ask({ tool: 'Bash', detail: 'x', ref: { id: ID }, waitMs: MIN })
    expect(await send({ t: 'claude.get', re: 'w' })).toMatchObject({
      sessions: [{ state: 'waiting' }],
    })
    await send({ t: 'ask.get', re: 'g' })
    await send({ t: 'ask.answer', re: 'n', id: job.ask.id, allow: false })
    expect(await send({ t: 'claude.get', re: 'b' })).toMatchObject({
      sessions: [{ state: 'working' }],
    })
    rig.terminals.terms = []
    rig.agent.terminalsChanged()
    expect(await send({ t: 'claude.get', re: 'c' })).toMatchObject({ sessions: [] })
  })

  it('keeps the last answers, who gave them and never the command', async () => {
    const { rig, send, addRule } = await setup()
    await send({ t: 'ask.get', re: 'g' })
    const job = await rig.agent.ask({
      tool: 'Bash',
      detail: 'rm -rf ~/precious',
      ref: { id: ID },
      waitMs: 30 * MIN,
    })
    await send({ t: 'ask.answer', re: 'n', id: job.ask.id, allow: false })
    expect(await send({ t: 'answers.get', re: 'h' })).toEqual({
      t: 'answers.list',
      re: 'h',
      items: [
        { at: expect.any(Number), tool: 'Bash', label: 'zsh 1', allow: false, by: 'My Pixel' },
      ],
    })
    expect(JSON.stringify(await send({ t: 'answers.get', re: 'i' }))).not.toContain('precious')
    expect(await addRule('Read', 'r')).toEqual({ t: 'ok', re: 'r' })
  })

  it('says where each waiting question runs', async () => {
    const { rig, send, phone } = await setup()
    expect(await send({ t: 'ask.where', re: 'a' })).toEqual({ t: 'ask.wheres', re: 'a', items: [] })
    const job = await rig.agent.ask({
      tool: 'Bash',
      detail: 'x',
      ref: { id: ID },
      waitMs: 30 * MIN,
      cwd: '/home/me/app',
    })
    const items = [{ id: job.ask.id, cwd: '/home/me/app' }]
    expect(await phone.nextOfKind('ask.wheres')).toMatchObject({ items })
    expect(await send({ t: 'ask.where', re: 'b' })).toMatchObject({ items })
    job.cancel()
    const plain = await rig.agent.ask({ tool: 'Bash', detail: 'x', waitMs: MIN })
    expect(await send({ t: 'ask.where', re: 'c' })).toMatchObject({
      items: [{ id: plain.ask.id, cwd: null }],
    })
    plain.cancel()
  })

  it('sends a list again only to a phone that asked for it', async () => {
    const { rig, send, seen } = await setup()
    await rig.approveRules.set('Read')
    await rig.agent.notify('needs', { id: ID })
    expect(await send({ t: 'rule.remove', re: 'x', rule: 'Read' })).toEqual({ t: 'ok', re: 'x' })
    expect(seen).toEqual([])
    await send({ t: 'rules.get', re: 'a' })
    await send({ t: 'rules.get', re: 'b' })
    await rig.agent.notify('done', { id: ID })
    expect(await send({ t: 'rule.revoke', re: 'y', id: ID })).toMatchObject({ code: 'gone' })
    expect(seen).toEqual([{ t: 'rules.list', defaults: [], sessions: [] }])
  })
})
