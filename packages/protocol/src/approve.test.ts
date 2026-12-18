import { describe, expect, it } from 'vitest'
import {
  approvalsState,
  approveUntilChallenge,
  MAX_RULE_TEXT,
  parseRule,
  ruleChallenge,
} from './approve.ts'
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
    const a = await ruleChallenge('Read', undefined, nonce)
    expect(await ruleChallenge('Read', undefined, nonce)).toEqual(a)
    expect(await ruleChallenge('Write', undefined, nonce)).not.toEqual(a)
    expect(await ruleChallenge('Read', 'Write', nonce)).not.toEqual(a)
    expect(await ruleChallenge('Read', undefined, toBase64Url(new Uint8Array(32)))).not.toEqual(a)
    // "ab" + "" is not "a" + "b".
    expect(await ruleChallenge('ab', '', nonce)).not.toEqual(await ruleChallenge('a', 'b', nonce))
  })

  it('make an Approve assertion useless for a longer approval', async () => {
    expect(await approveUntilChallenge(id, nonce)).not.toEqual(await approveChallenge(id, nonce))
  })
})

describe('messages', () => {
  const empty = { waiting: [], sessions: [], until: [], rules: [], history: [] }

  it('accept the phone requests', () => {
    for (const message of [
      { t: 'appr.get', re: 'a' },
      { t: 'ask.until', re: 'a', id, assertion },
      { t: 'until.revoke', re: 'a', id },
      { t: 'rule.begin', re: 'a', rule: 'Read' },
      { t: 'rule.begin', re: 'a', rule: 'Read', old: 'Write' },
      { t: 'rule.set', re: 'a', rule: 'Read', assertion },
      { t: 'rule.set', re: 'a', rule: 'Read', old: 'Write', assertion },
      { t: 'rule.remove', re: 'a', rule: 'Read' },
    ]) {
      expect(PhoneMessage.parse(message)).toEqual(message)
    }
  })

  it('accept the laptop answers', () => {
    const full = {
      waiting: [{ id, cwd: '/home/me/app' }],
      sessions: [{ term: id, label: 'zsh 1', state: 'working', at: 1 }],
      until: [{ id, tool: 'Bash', term: id, label: 'zsh 1', at: 2 }],
      rules: ['Read', 'Bash: git status'],
      history: [{ at: 3, tool: 'Bash', label: null, allow: true, by: 'default rule' }],
    }
    for (const message of [
      { t: 'appr.state', re: 'a', ...full },
      { t: 'appr.state', ...empty },
      { t: 'rule.challenge', re: 'a', nonce },
    ]) {
      expect(AgentMessage.parse(message)).toEqual(message)
    }
    expect(approvalsState.parse(full)).toEqual(full)
  })

  it('refuse extra fields and bad values', () => {
    expect(() => PhoneMessage.parse({ t: 'appr.get', re: 'a', extra: 1 })).toThrow()
    expect(() => PhoneMessage.parse({ t: 'rule.remove', re: 'a', rule: '' })).toThrow()
    expect(() => AgentMessage.parse({ t: 'appr.state', ...empty, command: 'ls' })).toThrow()
    expect(() =>
      AgentMessage.parse({
        t: 'appr.state',
        ...empty,
        sessions: [{ term: id, label: 'x', state: 'idle', at: 1 }],
      }),
    ).toThrow()
  })
})
