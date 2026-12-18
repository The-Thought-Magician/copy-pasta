import { describe, expect, it } from 'vitest'
import { approveSessionChallenge, MAX_RULE_TEXT, parseRule, ruleChallenge } from './approve.ts'
import { randomId, toBase64Url } from './bytes.ts'
import { assertion } from './fixtures.ts'
import { AgentMessage, PhoneMessage } from './messages.ts'
import { approveChallenge } from './push.ts'

const id = randomId()
const nonce = toBase64Url(new Uint8Array(32).fill(7))

describe('parseRule', () => {
  it('takes a tool alone, trimmed', () => {
    expect(parseRule('  Read ')).toEqual({ ok: true, rule: { tool: 'Read' }, text: 'Read' })
    expect(parseRule('mcp__x.y-z')).toMatchObject({ ok: true })
  })

  it('takes a Bash prefix and writes it in one form', () => {
    expect(parseRule('Bash:git   status ')).toEqual({
      ok: true,
      rule: { tool: 'Bash', prefix: 'git   status' },
      text: 'Bash: git   status',
    })
  })

  it('takes a path prefix, cleaned, with ~ kept', () => {
    expect(parseRule('Edit: ~/code//app/./')).toMatchObject({ ok: true, text: 'Edit: ~/code/app' })
    expect(parseRule('Read: ~')).toMatchObject({ ok: true, text: 'Read: ~' })
    expect(parseRule('Read: ~/')).toMatchObject({ ok: true, text: 'Read: ~' })
    expect(parseRule('Grep: /srv/data')).toMatchObject({ ok: true, rule: { prefix: '/srv/data' } })
  })

  it('refuses what cannot be a rule', () => {
    const bad = [
      '',
      '   ',
      'x'.repeat(MAX_RULE_TEXT + 1),
      'Read\nWrite',
      'Bad tool',
      ': git',
      'Bash:',
      'Bash:   ',
      'Bash: git status; rm -rf ~',
      'Bash: git status && x',
      'Bash: a | b',
      'Bash: echo `x`',
      'Bash: echo $(x)',
      'Bash: a > b',
      'Bash: a < b',
      'WebFetch: example.com',
      'Edit: code/app',
      'Edit: ~/code/../../.ssh',
      'Edit: /',
      'Edit: /a/..',
    ]
    for (const text of bad) {
      expect(parseRule(text), text).toMatchObject({ ok: false })
    }
  })
})

describe('challenges', () => {
  it('are bound to what they approve', async () => {
    const a = await ruleChallenge('Read', nonce)
    expect(await ruleChallenge('Read', nonce)).toEqual(a)
    expect(await ruleChallenge('Write', nonce)).not.toEqual(a)
    expect(await ruleChallenge('Read', toBase64Url(new Uint8Array(32)))).not.toEqual(a)
  })

  it('make an Approve assertion useless for a longer approval', async () => {
    expect(await approveSessionChallenge(id, nonce)).not.toEqual(await approveChallenge(id, nonce))
  })
})

describe('messages', () => {
  it('accept the phone requests', () => {
    for (const message of [
      { t: 'ask.session', re: 'a', id, assertion },
      { t: 'rules.get', re: 'a' },
      { t: 'rule.begin', re: 'a', rule: 'Read' },
      { t: 'rule.add', re: 'a', rule: 'Read', assertion },
      { t: 'rule.remove', re: 'a', rule: 'Read' },
      { t: 'rule.revoke', re: 'a', id },
      { t: 'claude.get', re: 'a' },
      { t: 'answers.get', re: 'a' },
      { t: 'ask.where', re: 'a' },
    ]) {
      expect(PhoneMessage.parse(message)).toEqual(message)
    }
  })

  it('accept the laptop answers, with or without re', () => {
    const session = { id, tool: 'Bash', terminal: id, label: 'zsh 1', at: 2 }
    const item = { at: 3, tool: 'Bash', label: null, allow: true, by: 'default rule' }
    for (const message of [
      { t: 'rules.list', re: 'a', defaults: ['Read'], sessions: [session] },
      { t: 'rules.list', defaults: [], sessions: [] },
      { t: 'rule.challenge', re: 'a', nonce },
      {
        t: 'claude.list',
        re: 'a',
        sessions: [{ terminal: id, label: 'zsh 1', state: 'working', since: 1 }],
      },
      { t: 'claude.list', sessions: [] },
      { t: 'answers.list', re: 'a', items: [item] },
      {
        t: 'ask.wheres',
        items: [
          { id, cwd: '/home/me/app' },
          { id, cwd: null },
        ],
      },
    ]) {
      expect(AgentMessage.parse(message)).toEqual(message)
    }
  })

  it('refuse extra fields and bad values', () => {
    expect(() => PhoneMessage.parse({ t: 'rules.get', re: 'a', extra: 1 })).toThrow()
    expect(() => PhoneMessage.parse({ t: 'rule.remove', re: 'a', rule: '' })).toThrow()
    expect(() =>
      AgentMessage.parse({ t: 'rules.list', defaults: [], sessions: [], command: 'ls' }),
    ).toThrow()
    expect(() =>
      AgentMessage.parse({
        t: 'claude.list',
        sessions: [{ terminal: id, label: 'x', state: 'idle', since: 1 }],
      }),
    ).toThrow()
  })
})
