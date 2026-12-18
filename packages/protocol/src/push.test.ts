import { describe, expect, it } from 'vitest'
import { randomId, toBase64Url } from './bytes.ts'
import { assertion } from './fixtures.ts'
import { AgentMessage, PhoneMessage } from './messages.ts'
import { approveChallenge, DEFAULT_MODES, pushSubscription } from './push.ts'

const id = randomId()
const sub = {
  endpoint: 'https://push.example.com/send/abc',
  p256dh: toBase64Url(new Uint8Array(65).fill(4)),
  auth: toBase64Url(new Uint8Array(16).fill(5)),
}
const ask = { id, tool: 'Bash', term: id, label: 'zsh 1', at: 1, detail: 'ls' }

describe('push messages', () => {
  it('accept the phone requests', () => {
    for (const message of [
      { t: 'push.get', re: 'a' },
      { t: 'push.set', re: 'a', sub, modes: DEFAULT_MODES },
      { t: 'push.modes', re: 'a', modes: { ...DEFAULT_MODES, done: 'quiet' } },
      { t: 'push.off', re: 'a' },
      { t: 'ask.get', re: 'a' },
      { t: 'ask.answer', re: 'a', id, allow: false },
      { t: 'ask.begin', re: 'a', id },
      { t: 'ask.approve', re: 'a', id, assertion },
    ]) {
      expect(PhoneMessage.parse(message)).toEqual(message)
    }
  })

  it('accept the laptop answers', () => {
    for (const message of [
      { t: 'push.info', re: 'a', key: sub.p256dh, on: true, modes: DEFAULT_MODES },
      { t: 'ask.list', re: 'a', asks: [ask] },
      { t: 'ask.new', ask: { ...ask, term: null, label: null } },
      { t: 'ask.gone', id },
      { t: 'ask.challenge', re: 'a', id, nonce: toBase64Url(new Uint8Array(32)) },
    ]) {
      expect(AgentMessage.parse(message)).toEqual(message)
    }
  })

  it('refuse extra fields, unknown modes and a long detail', () => {
    expect(() => PhoneMessage.parse({ t: 'push.off', re: 'a', extra: 1 })).toThrow()
    expect(() =>
      PhoneMessage.parse({ t: 'push.modes', re: 'a', modes: { ...DEFAULT_MODES, done: 'loud!' } }),
    ).toThrow()
    expect(() =>
      AgentMessage.parse({ t: 'ask.new', ask: { ...ask, detail: 'x'.repeat(2001) } }),
    ).toThrow()
  })
})

describe('pushSubscription', () => {
  it('takes https endpoints and local http ones', () => {
    for (const endpoint of [sub.endpoint, 'http://127.0.0.1:9/x', 'http://localhost:9/x']) {
      expect(pushSubscription.safeParse({ ...sub, endpoint }).success).toBe(true)
    }
  })

  it('refuses other endpoints and wrong key sizes', () => {
    for (const endpoint of [
      'http://push.example.com/x',
      'https://user:pw@push.example.com/x',
      'https://u@push.example.com/x',
      'ftp://push.example.com/x',
      'nonsense',
    ]) {
      expect(pushSubscription.safeParse({ ...sub, endpoint }).success).toBe(false)
    }
    expect(pushSubscription.safeParse({ ...sub, auth: sub.p256dh }).success).toBe(false)
  })
})

describe('approveChallenge', () => {
  it('is bound to the question and to the nonce', async () => {
    const nonce = toBase64Url(new Uint8Array(32).fill(1))
    const other = toBase64Url(new Uint8Array(32).fill(2))
    const first = await approveChallenge(id, nonce)
    expect(first).toHaveLength(32)
    expect(await approveChallenge(id, nonce)).toEqual(first)
    expect(await approveChallenge(id, other)).not.toEqual(first)
    expect(await approveChallenge(randomId(), nonce)).not.toEqual(first)
  })
})
