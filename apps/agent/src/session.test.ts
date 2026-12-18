import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  encodeMessage,
  FEATURES_HINT,
  type PhoneMessage,
  randomId,
  SYSTEM_HINT,
  type SystemInfo,
  sha256,
  toBase64Url,
  verifyToken,
} from '@copy-pasta/protocol'
import { describe, expect, it, vi } from 'vitest'
import { makeRig, type Phone, type Rig, SECRET } from '../test/rig.ts'
import { TOKEN_TTL_MS } from './pairing.ts'
import { WSL_SYSTEM } from './system.ts'
import { TermError } from './terminals.ts'

const MIN = 60_000
const HOUR = 60 * MIN
const ID = 'AAAAAAAAAAAAAAAAAAAAAA'
const GUID = '{0A1B2C3D-4E5F-6789-ABCD-EF0123456789}'
const GONE = '{11111111-2222-3333-4444-555555555555}'
// What every agent lists on top of its laptop features, apart from the activity log.
const DEVICE_FEATURES = ['devices', 'devices.manage', 'term.owner']

async function locked(): Promise<{ rig: Rig; phone: Phone }> {
  const rig = await makeRig()
  const phone = await rig.addDevice()
  await phone.handshake()
  return { rig, phone }
}

async function unlocked(): Promise<{ rig: Rig; phone: Phone }> {
  const rig = await makeRig()
  const phone = await rig.addDevice()
  await phone.ready()
  return { rig, phone }
}

function closed(rig: Rig, phone: Phone): boolean {
  return rig.published.some((p) => p.conn === phone.key && p.message.event === 'close')
}

describe('locked session', () => {
  const requests: PhoneMessage[] = [
    { t: 'lock' },
    { t: 'clip.set', re: 'r1', text: 'secret stuff', secret: true },
    { t: 'clip.get', re: 'r2' },
    { t: 'clip.history', re: 'r2' },
    { t: 'clip.item', re: 'r2', id: GUID },
    { t: 'term.open', re: 'r3', shell: 'zsh', cols: 80, rows: 24 },
    { t: 'term.attach', re: 'r4', id: ID, cols: 80, rows: 24 },
    { t: 'term.input', id: ID, data: 'rm -rf ~\r' },
    { t: 'term.resize', id: ID, cols: 80, rows: 24 },
    { t: 'term.detach', id: ID },
    { t: 'term.kill', id: ID },
    { t: 'term.typed', id: ID, length: 5 },
    { t: 'term.read', re: 'r6', id: ID },
    { t: 'term.line', re: 'r7', id: ID, row: 3 },
    { t: 'power', re: 'r5', action: 'shutdown' },
    { t: 'file.offer', id: ID, name: 'a.txt', size: 1, sha256: toBase64Url(new Uint8Array(32)) },
    { t: 'file.ack', id: ID, offset: 0 },
    { t: 'file.done', id: ID },
    { t: 'file.cancel', id: ID, reason: 'x' },
  ]

  it.each(requests)('answers $t with an error and does nothing', async (request) => {
    const { rig, phone } = await locked()
    await phone.sendMessage(request)
    const reply = await phone.next()
    expect(reply).toMatchObject({ t: 'error', code: 'locked' })
    if (reply.t === 'error' && 're' in request) expect(reply.re).toBe(request.re)
    expect(rig.clipboard.writes).toEqual([])
    expect(rig.clipboard.historyReads).toBe(0)
    expect(rig.power.performed).toEqual([])
    expect(rig.terminals.calls).toEqual([])
    expect(closed(rig, phone)).toBe(false)
  })

  it('answers a file chunk with an error and writes nothing', async () => {
    const { rig, phone } = await locked()
    await phone.sendMessage({ t: 'file.chunk', id: ID, offset: 0, data: new Uint8Array([1, 2, 3]) })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'locked' })
    expect(await readdirOf(rig.downloads)).toEqual([])
  })

  it('does not count locked messages as user actions', async () => {
    const { rig, phone } = await unlocked()
    await phone.sendMessage({ t: 'lock' })
    await phone.nextOfKind('state')
    await phone.sendMessage({ t: 'clip.get', re: 'x' })
    expect(await phone.next()).toMatchObject({ code: 'locked' })
    expect(rig.agent.devices()[0]?.unlocked).toBe(false)
  })
})

async function readdirOf(dir: string): Promise<string[]> {
  const { readdir } = await import('node:fs/promises')
  return readdir(dir)
}

describe('unlock', () => {
  it('accepts a real signed assertion, stores the counter and returns a fresh 90 day token', async () => {
    const { rig, phone } = await locked()
    const state = await phone.unlock({ counter: 7 })
    expect(state).toMatchObject({ t: 'state', unlocked: true, host: 'laptop', terms: [] })
    if (state.t !== 'state' || !state.token) throw new Error('no token')
    const claims = await verifyToken(SECRET, state.token, rig.timers.now())
    expect(claims).toEqual({
      sub: `device:${phone.device.id}`,
      exp: rig.timers.now() + TOKEN_TTL_MS,
    })
    expect(rig.devices.get(phone.device.id)?.counter).toBe(7)
    expect(rig.lines).toContain('unlock.ok device="My Pixel"')
  })

  it('issues a new token on every unlocked state', async () => {
    const { rig, phone } = await unlocked()
    rig.timers.advance(5 * MIN)
    rig.terminals.terms.push({ id: ID, shell: 'zsh' })
    rig.agent.terminalsChanged()
    const state = await phone.nextOfKind('state')
    if (!state.token) throw new Error('no token')
    const claims = await verifyToken(SECRET, state.token, rig.timers.now())
    expect(claims?.exp).toBe(rig.timers.now() + TOKEN_TTL_MS)
  })

  it.each([
    [
      'a challenge that is not bound to this connection',
      { challenge: toBase64Url(new Uint8Array(32)) },
    ],
    ['another origin', { origin: 'https://evil.example' }],
    ['another rp id', { rpId: 'evil.example' }],
    ['no user verification', { userVerified: false }],
    ['the wrong ceremony type', { type: 'webauthn.create' }],
  ])('refuses an assertion with %s', async (_name, options) => {
    const { rig, phone } = await locked()
    const reply = await phone.unlock({ counter: 3, ...options })
    expect(reply).toMatchObject({ t: 'error', code: 'unlock_failed' })
    expect(rig.devices.get(phone.device.id)?.counter).toBe(0)
    await phone.sendMessage({ t: 'clip.get', re: 'x' })
    expect(await phone.next()).toMatchObject({ code: 'locked' })
    const good = await phone.unlock({ counter: 3 })
    expect(good).toMatchObject({ t: 'state', unlocked: true })
  })

  it("refuses another device's credential", async () => {
    const rig = await makeRig()
    const mine = await rig.addDevice('Mine')
    const other = await rig.addDevice('Other')
    await mine.handshake()
    const { unlockChallenge } = await import('@copy-pasta/protocol')
    const challenge = toBase64Url(await unlockChallenge(mine.transcript ?? new Uint8Array()))
    await mine.sendMessage({
      t: 'unlock',
      assertion: await other.passkey.assert(challenge, { counter: 1 }),
    })
    expect(await mine.next()).toMatchObject({ t: 'error', code: 'unlock_failed' })
    const forged = await other.passkey.assert(challenge, { counter: 1 })
    await mine.sendMessage({
      t: 'unlock',
      assertion: { ...forged, id: mine.passkey.credentialId, rawId: mine.passkey.credentialId },
    })
    expect(await mine.next()).toMatchObject({ t: 'error', code: 'unlock_failed' })
    expect(rig.agent.devices().find((d) => d.name === 'Mine')?.unlocked).toBe(false)
  })

  it('refuses a replayed counter', async () => {
    const { rig, phone } = await unlocked()
    const again = phone.another()
    await again.handshake()
    expect(await again.unlock({ counter: 1 })).toMatchObject({ t: 'error', code: 'unlock_failed' })
    expect(rig.devices.get(phone.device.id)?.counter).toBe(1)
  })

  it('ends the session after five failed unlocks', async () => {
    const { rig, phone } = await locked()
    for (let i = 0; i < 4; i++) {
      expect(await phone.unlock({ userVerified: false })).toMatchObject({ code: 'unlock_failed' })
    }
    await phone.sendMessage({
      t: 'unlock',
      assertion: await phone.passkey.assert('x', { userVerified: false }),
    })
    expect(await phone.nextOfKind('error')).toMatchObject({ code: 'unlock_failed' })
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
    expect(rig.lines).toContain('session.end reason="too many failed unlocks" device="My Pixel"')
  })

  it('does not open the window when the device is revoked while the assertion is checked', async () => {
    let reached: () => void = () => undefined
    const arrived = new Promise<void>((resolve) => (reached = resolve))
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    let verified: () => void = () => undefined
    const checked = new Promise<void>((resolve) => (verified = resolve))
    const rig = await makeRig({
      wrapVerifier: (real) => ({
        ...real,
        authenticate: async (input) => {
          reached()
          await gate
          const counter = await real.authenticate(input)
          verified()
          return counter
        },
      }),
    })
    const phone = await rig.addDevice()
    await phone.handshake()
    const { unlockChallenge } = await import('@copy-pasta/protocol')
    const challenge = toBase64Url(await unlockChallenge(phone.transcript ?? new Uint8Array()))
    await phone.sendMessage({
      t: 'unlock',
      assertion: await phone.passkey.assert(challenge, { counter: 2 }),
    })
    await arrived
    await rig.agent.revoke(phone.device.id)
    await rig.devices.add(phone.device)
    release()
    await checked
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(rig.devices.get(phone.device.id)?.counter).toBe(0)
    expect(rig.agent.devices()[0]?.unlocked).toBe(false)
    const again = phone.another()
    expect(await again.handshake()).toMatchObject({ t: 'state', unlocked: false })
  })

  it('logs a failed unlock with the device name and nothing secret', async () => {
    const { rig, phone } = await locked()
    await phone.unlock({ userVerified: false })
    expect(rig.lines).toContain('unlock.failed device="My Pixel"')
  })
})

describe('unlock window', () => {
  it('ends after 15 minutes without a user action and tells the phone', async () => {
    const { rig, phone } = await unlocked()
    rig.timers.advance(15 * MIN)
    expect(await phone.nextOfKind('state')).toMatchObject({ unlocked: false, terms: [] })
    await phone.sendMessage({ t: 'clip.get', re: 'x' })
    expect(await phone.next()).toMatchObject({ code: 'locked' })
  })

  it('is kept alive by user actions', async () => {
    const { rig, phone } = await unlocked()
    for (let i = 0; i < 3; i++) {
      rig.timers.advance(10 * MIN)
      await phone.sendMessage({ t: 'clip.get', re: `r${i}` })
      expect((await phone.nextOfKind('clip.value')).re).toBe(`r${i}`)
    }
    expect(rig.agent.devices()[0]?.unlocked).toBe(true)
  })

  it('is not kept alive by file acknowledgements or chunks', async () => {
    const { rig, phone } = await unlocked()
    rig.timers.advance(10 * MIN)
    await phone.sendMessage({ t: 'file.ack', id: ID, offset: 0 })
    await phone.sendMessage({ t: 'file.chunk', id: ID, offset: 0, data: new Uint8Array([1]) })
    await phone.nextOfKind('file.cancel')
    rig.timers.advance(5 * MIN)
    expect(await phone.nextOfKind('state')).toMatchObject({ unlocked: false })
  })

  it('ends 12 hours after the unlock however busy the owner is', async () => {
    const { rig, phone } = await unlocked()
    for (let elapsed = 0; elapsed < 12 * HOUR - 10 * MIN; elapsed += 10 * MIN) {
      rig.timers.advance(10 * MIN)
      await phone.sendMessage({ t: 'clip.get', re: 'k' })
      await phone.nextOfKind('clip.value')
    }
    rig.timers.advance(10 * MIN)
    expect(await phone.nextOfKind('state')).toMatchObject({ unlocked: false })
  })

  it('lock ends it at once and sends the state', async () => {
    const { rig, phone } = await unlocked()
    await phone.sendMessage({ t: 'lock' })
    expect(await phone.nextOfKind('state')).toMatchObject({ unlocked: false })
    expect(rig.agent.devices()[0]?.unlocked).toBe(false)
  })

  it('treats an action after the deadline as locked even if the timer has not fired', async () => {
    const { rig, phone } = await unlocked()
    rig.timers.time += 16 * MIN
    await phone.sendMessage({ t: 'clip.get', re: 'late' })
    expect(await phone.nextOfKind('error')).toMatchObject({ code: 'locked', re: 'late' })
  })
})

describe('clipboard', () => {
  it('sets the clipboard and answers ok', async () => {
    const { rig, phone } = await unlocked()
    await phone.sendMessage({ t: 'clip.set', re: 'a', text: 'new text', secret: false })
    expect(await phone.next()).toEqual({ t: 'ok', re: 'a' })
    await phone.sendMessage({ t: 'clip.set', re: 'b', text: 'pw', secret: true })
    expect(await phone.next()).toEqual({ t: 'ok', re: 'b' })
    expect(rig.clipboard.writes).toEqual([
      { text: 'new text', secret: false },
      { text: 'pw', secret: true },
    ])
  })

  it('reads the clipboard', async () => {
    const { rig, phone } = await unlocked()
    rig.clipboard.value = { text: 'laptop text', secret: true }
    await phone.sendMessage({ t: 'clip.get', re: 'g' })
    expect(await phone.next()).toEqual({
      t: 'clip.value',
      text: 'laptop text',
      secret: true,
      re: 'g',
    })
  })

  it('answers a clipboard failure with an error and never logs the text', async () => {
    const { rig, phone } = await unlocked()
    rig.clipboard.failure = Object.assign(new Error('secret clipboard text'), { code: 'EBUSY' })
    await phone.sendMessage({ t: 'clip.set', re: 'a', text: 'hunter2', secret: true })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'clipboard', re: 'a' })
    await phone.sendMessage({ t: 'clip.get', re: 'b' })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'clipboard', re: 'b' })
    expect(rig.lines.join('\n')).not.toMatch(/hunter2|secret clipboard text/)
    expect(rig.lines).toContain('clip.failed code=EBUSY')
  })

  it('answers an error when the clipboard grows past the frame limit once escaped', async () => {
    const { rig, phone } = await unlocked()
    rig.clipboard.value = { text: '\u0001'.repeat(60 * 1024), secret: false }
    await phone.sendMessage({ t: 'clip.get', re: 'ctl' })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'too_large', re: 'ctl' })
  })

  it('answers an error when the laptop clipboard is larger than 64 KiB', async () => {
    const { rig, phone } = await unlocked()
    rig.clipboard.value = { text: 'x'.repeat(64 * 1024 + 1), secret: false }
    await phone.sendMessage({ t: 'clip.get', re: 'big' })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'too_large', re: 'big' })
  })
})

describe('clipboard history', () => {
  const items = [
    { id: GUID, kind: 'text', at: 1_700_000_000_000, preview: 'first', cut: false },
    { id: GONE, kind: 'image', at: 1_699_999_000_000, preview: '', cut: false },
  ] as const

  it('lists the history and answers the request', async () => {
    const { rig, phone } = await unlocked()
    rig.clipboard.historyList = { state: 'available', items: [...items] }
    await phone.sendMessage({ t: 'clip.history', re: 'h' })
    expect(await phone.next()).toEqual({
      t: 'clip.list',
      re: 'h',
      state: 'available',
      items: [...items],
    })
  })

  it.each(['off', 'unsupported'] as const)('says when history is %s', async (state) => {
    const { rig, phone } = await unlocked()
    rig.clipboard.historyList = { state, items: [] }
    await phone.sendMessage({ t: 'clip.history', re: 'h' })
    expect(await phone.next()).toEqual({ t: 'clip.list', re: 'h', state, items: [] })
  })

  it('sends the whole text of one item', async () => {
    const { rig, phone } = await unlocked()
    rig.clipboard.historyTexts.set(GUID, { status: 'ok', text: 'a\r\nb 🎉' })
    await phone.sendMessage({ t: 'clip.item', re: 'i', id: GUID })
    expect(await phone.next()).toEqual({ t: 'clip.text', re: 'i', text: 'a\r\nb 🎉' })
  })

  it.each([
    ['gone', { status: 'gone' }, 'gone'],
    ['not text', { status: 'not_text' }, 'not_text'],
    ['too large for the laptop script', { status: 'large' }, 'too_large'],
    ['larger than 64 KiB', { status: 'ok', text: 'x'.repeat(64 * 1024 + 1) }, 'too_large'],
    [
      'larger than a frame once escaped',
      { status: 'ok', text: '\u0001'.repeat(60 * 1024) },
      'too_large',
    ],
  ] as const)('answers an error for an item that is %s', async (_name, found, code) => {
    const { rig, phone } = await unlocked()
    rig.clipboard.historyTexts.set(GUID, found)
    await phone.sendMessage({ t: 'clip.item', re: 'i', id: GUID })
    expect(await phone.next()).toMatchObject({ t: 'error', code, re: 'i' })
  })

  it('answers gone for an id that was never there', async () => {
    const { phone } = await unlocked()
    await phone.sendMessage({ t: 'clip.item', re: 'i', id: GONE })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'gone', re: 'i' })
  })

  it('answers an error and never logs the history when the laptop fails', async () => {
    const { rig, phone } = await unlocked()
    rig.clipboard.historyList = { state: 'available', items: [...items] }
    rig.clipboard.failure = Object.assign(new Error('first'), { code: 'EBUSY' })
    await phone.sendMessage({ t: 'clip.history', re: 'a' })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'clipboard', re: 'a' })
    await phone.sendMessage({ t: 'clip.item', re: 'b', id: GUID })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'clipboard', re: 'b' })
    expect(rig.lines.join('\n')).not.toMatch(/first/)
    expect(rig.lines).toEqual(expect.arrayContaining(['clip.failed code=EBUSY']))
  })

  it('logs nothing about a successful read, not even a count', async () => {
    const { rig, phone } = await unlocked()
    rig.clipboard.historyList = { state: 'available', items: [...items] }
    rig.clipboard.historyTexts.set(GUID, { status: 'ok', text: 'secret words' })
    const before = rig.lines.length
    await phone.sendMessage({ t: 'clip.history', re: 'a' })
    await phone.next()
    await phone.sendMessage({ t: 'clip.item', re: 'b', id: GUID })
    await phone.next()
    expect(rig.lines.slice(before)).toEqual([])
  })

  it.each([
    ['list', { t: 'clip.history', re: 'g' }],
    ['item', { t: 'clip.item', re: 'g', id: GUID }],
  ] as const)('never sends a %s that was read before the window ended', async (_name, request) => {
    const { rig, phone } = await unlocked()
    rig.clipboard.historyList = { state: 'available', items: [...items] }
    rig.clipboard.historyTexts.set(GUID, { status: 'ok', text: 'secret words' })
    let release: () => void = () => undefined
    rig.clipboard.gate = new Promise<void>((resolve) => (release = resolve))
    await phone.sendMessage(request)
    await vi.waitFor(() => expect(rig.clipboard.historyReads).toBe(1))
    rig.timers.advance(15 * MIN)
    expect(await phone.next()).toMatchObject({ t: 'state', unlocked: false })
    release()
    await phone.sendMessage({ t: 'clip.history', re: 'after' })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'locked', re: 'after' })
    expect(rig.clipboard.historyReads).toBe(1)
  })
})

describe('power', () => {
  it('answers ok first and runs the action only after that reply was published', async () => {
    const { rig, phone } = await unlocked()
    let publishedAtRun = -1
    rig.power.perform = async (action: string) => {
      publishedAtRun = rig.published.length
      rig.power.performed.push(action)
    }
    const before = rig.published.length
    await phone.sendMessage({ t: 'power', re: 'p', action: 'sleep' })
    expect(await phone.next()).toEqual({ t: 'ok', re: 'p' })
    expect(rig.power.performed).toEqual(['sleep'])
    expect(publishedAtRun).toBeGreaterThan(before)
    expect(rig.lines).toContain('power.requested action=sleep device="My Pixel"')
  })

  it.each(['shutdown', 'restart', 'hibernate', 'lock'] as const)(
    'passes %s through',
    async (action) => {
      const { rig, phone } = await unlocked()
      await phone.sendMessage({ t: 'power', re: 'p', action })
      await phone.next()
      expect(rig.power.performed).toEqual([action])
    },
  )

  it('logs a failing action by code and keeps the session', async () => {
    const { rig, phone } = await unlocked()
    rig.power.failure = new Error('power sleep failed')
    await phone.sendMessage({ t: 'power', re: 'p', action: 'sleep' })
    await phone.next()
    await rig.power.done.catch(() => undefined)
    await vi.waitFor(() => expect(rig.lines).toContain('power.failed action=sleep code=Error'))
    expect(closed(rig, phone)).toBe(false)
  })
})

describe('terminals', () => {
  it('routes terminal messages and answers the open request', async () => {
    const { rig, phone } = await unlocked()
    await phone.sendMessage({ t: 'term.open', re: 't', shell: 'powershell', cols: 90, rows: 30 })
    expect(await phone.next()).toEqual({ t: 'term.opened', re: 't', id: rig.terminals.nextId })
    expect(rig.terminals.calls).toEqual(['open powershell 90x30'])
    await phone.sendMessage({ t: 'term.input', id: rig.terminals.nextId, data: 'dir\r' })
    await phone.sendMessage({ t: 'term.resize', id: rig.terminals.nextId, cols: 50, rows: 20 })
    await phone.sendMessage({ t: 'clip.get', re: 'sync' })
    await phone.nextOfKind('clip.value')
    expect(rig.terminals.attachments[0]?.written).toEqual(['dir\r'])
    expect(rig.terminals.attachments[0]?.resizes).toEqual([[50, 20]])
  })

  it('sends terminal output to the phone', async () => {
    const { rig, phone } = await unlocked()
    await phone.sendMessage({ t: 'term.open', re: 't', shell: 'zsh', cols: 80, rows: 24 })
    await phone.nextOfKind('term.opened')
    await rig.terminals.sinks[0]?.output(rig.terminals.nextId, 'hello\r\n')
    expect(await phone.nextOfKind('term.output')).toEqual({
      t: 'term.output',
      id: rig.terminals.nextId,
      data: 'hello\r\n',
    })
  })

  it('answers a terminal error with its code and the request id', async () => {
    const { rig, phone } = await unlocked()
    rig.terminals.failure = new TermError('too_many', 'too many terminals')
    await phone.sendMessage({ t: 'term.open', re: 't', shell: 'zsh', cols: 80, rows: 24 })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'too_many', re: 't' })
  })

  it('answers an unexpected failure with an internal error and keeps the session', async () => {
    const { rig, phone } = await unlocked()
    rig.terminals.failure = Object.assign(new Error('boom'), { code: 'EFAULT' })
    await phone.sendMessage({ t: 'term.open', re: 't', shell: 'zsh', cols: 80, rows: 24 })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'internal', re: 't' })
    await phone.sendMessage({ t: 'term.kill', id: ID })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'internal' })
    expect(rig.lines).toContain('session.handler_failed code=EFAULT')
    expect(closed(rig, phone)).toBe(false)
  })
})

describe('terminal text', () => {
  it('answers term.read with the text of the terminal', async () => {
    const { rig, phone } = await unlocked()
    rig.terminals.text = 'line one\nline two'
    await phone.sendMessage({ t: 'term.read', re: 'x', id: ID })
    expect(await phone.next()).toEqual({ t: 'term.text', re: 'x', text: 'line one\nline two' })
    expect(rig.terminals.calls).toEqual([`read ${ID}`])
  })

  it('answers term.line with the line that covers the row', async () => {
    const { rig, phone } = await unlocked()
    await phone.sendMessage({ t: 'term.line', re: 'y', id: ID, row: 5 })
    expect(await phone.next()).toEqual({ t: 'term.text', re: 'y', text: 'a whole line' })
    expect(rig.terminals.calls).toEqual([`line ${ID} 5`])
  })

  it('answers a failure with its code and the request id, and logs no text', async () => {
    const { rig, phone } = await unlocked()
    rig.terminals.failure = new TermError('unsupported', 'select the text instead')
    await phone.sendMessage({ t: 'term.line', re: 'z', id: ID, row: 5 })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'unsupported', re: 'z' })
    expect(rig.lines.join('\n')).not.toContain('a whole line')
  })

  it('counts a read as use of the phone, so it keeps the unlock alive', async () => {
    const { rig, phone } = await unlocked()
    rig.timers.advance(14 * MIN)
    await phone.sendMessage({ t: 'term.read', re: 'x', id: ID })
    await phone.next()
    rig.timers.advance(14 * MIN)
    await phone.sendMessage({ t: 'term.read', re: 'x2', id: ID })
    expect(await phone.next()).toMatchObject({ t: 'term.text', re: 'x2' })
  })

  it('never sends text that was read before the window ended', async () => {
    const { rig, phone } = await unlocked()
    let release: () => void = () => undefined
    rig.terminals.gate = new Promise<void>((resolve) => (release = resolve))
    await phone.sendMessage({ t: 'term.read', re: 'r', id: ID })
    await vi.waitFor(() => expect(rig.terminals.calls).toContain(`read ${ID}`))
    rig.timers.advance(15 * MIN)
    expect(await phone.next()).toMatchObject({ t: 'state', unlocked: false })
    const before = rig.published.length
    release()
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve))
    expect(rig.published.slice(before)).toEqual([])
    await phone.sendMessage({ t: 'term.line', re: 'after', id: ID, row: 0 })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'locked', re: 'after' })
  })
})

describe('a window that ends while work is pending', () => {
  it('detaches a terminal that tmux finished opening after the lock', async () => {
    const { rig, phone } = await unlocked()
    let release: () => void = () => undefined
    rig.terminals.gate = new Promise<void>((resolve) => (release = resolve))
    await phone.sendMessage({ t: 'term.open', re: 't', shell: 'zsh', cols: 80, rows: 24 })
    await vi.waitFor(() => expect(rig.terminals.calls).toContain('open zsh 80x24'))
    rig.timers.advance(15 * MIN)
    expect(await phone.nextOfKind('state')).toMatchObject({ unlocked: false })
    release()
    await vi.waitFor(() => expect(rig.terminals.attachments[0]?.detaches).toBeGreaterThan(0))
    expect(await phone.nextOfKind('error')).toMatchObject({ code: 'locked', re: 't' })
    await rig.terminals.sinks[0]?.output(rig.terminals.nextId, 'secret output')
    await phone.sendMessage({ t: 'clip.get', re: 'x' })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'locked', re: 'x' })
  })

  it('never sends terminal output once the window is closed', async () => {
    const { rig, phone } = await unlocked()
    await phone.sendMessage({ t: 'term.open', re: 't', shell: 'zsh', cols: 80, rows: 24 })
    await phone.nextOfKind('term.opened')
    await phone.sendMessage({ t: 'lock' })
    await phone.nextOfKind('state')
    const before = rig.published.length
    await rig.terminals.sinks[0]?.output(rig.terminals.nextId, 'late output')
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve))
    expect(rig.published.slice(before)).toEqual([])
  })

  it('never sends the clipboard that was read before the window ended', async () => {
    const { rig, phone } = await unlocked()
    let release: () => void = () => undefined
    rig.clipboard.gate = new Promise<void>((resolve) => (release = resolve))
    await phone.sendMessage({ t: 'clip.get', re: 'g' })
    await vi.waitFor(() => expect(rig.clipboard.reads).toBe(1))
    rig.timers.advance(15 * MIN)
    expect(await phone.next()).toMatchObject({ t: 'state', unlocked: false })
    release()
    await phone.sendMessage({ t: 'clip.get', re: 'after' })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'locked', re: 'after' })
  })
})

describe('files', () => {
  it('receives a file from the phone into Downloads', async () => {
    const { rig, phone } = await unlocked()
    const content = new TextEncoder().encode('from the phone')
    const id = randomId()
    await phone.sendMessage({
      t: 'file.offer',
      id,
      name: 'phone.txt',
      size: content.length,
      sha256: toBase64Url(await sha256(content)),
    })
    expect(await phone.next()).toEqual({ t: 'file.ack', id, offset: 0 })
    await phone.sendMessage({ t: 'file.chunk', id, offset: 0, data: content })
    expect(await phone.next()).toEqual({ t: 'file.ack', id, offset: content.length })
    expect(await phone.next()).toEqual({ t: 'file.done', id })
    expect(await readFile(join(rig.downloads, 'phone.txt'), 'utf8')).toBe('from the phone')
  })

  it('sends a file to the phone', async () => {
    const { rig, phone } = await unlocked()
    const path = join(rig.dir, 'to-phone.txt')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(path, 'hello phone')
    const job = await rig.agent.sendFile(path)
    expect(job.device).toBe('My Pixel')
    const offer = await phone.nextOfKind('file.offer')
    expect(offer).toMatchObject({ name: 'to-phone.txt', size: 11 })
    await phone.sendMessage({ t: 'file.ack', id: offer.id, offset: 0 })
    const chunk = await phone.next()
    if (chunk.t !== 'file.chunk') throw new Error('no chunk')
    expect(new TextDecoder().decode(chunk.data)).toBe('hello phone')
    await phone.sendMessage({ t: 'file.ack', id: offer.id, offset: 11 })
    await phone.sendMessage({ t: 'file.done', id: offer.id })
    expect(await job.done).toEqual({ ok: true })
  })

  describe('a laptop to phone transfer that loses the phone', () => {
    const TEN_MIN = 10 * MIN

    async function started(content = 'hello phone') {
      const { rig, phone } = await unlocked()
      const path = join(rig.dir, 'to-phone.txt')
      const { writeFile } = await import('node:fs/promises')
      await writeFile(path, content)
      const job = await rig.agent.sendFile(path)
      const states: string[] = []
      job.watch((state) => states.push(state))
      const offer = await phone.nextOfKind('file.offer')
      return { rig, phone, path, job, states, offer }
    }

    it('waits for the phone, offers the same file again and continues from the phone offset', async () => {
      const { rig, phone, job, states, offer } = await started()
      phone.close()
      await vi.waitFor(() => expect(states).toEqual(['waiting']))
      rig.timers.advance(9 * MIN)
      const back = phone.another()
      expect(await back.handshake()).toMatchObject({ unlocked: true })
      const again = await back.nextOfKind('file.offer')
      expect(again).toEqual(offer)
      expect(states).toEqual(['waiting', 'sending'])
      await back.sendMessage({ t: 'file.ack', id: offer.id, offset: 5 })
      const chunk = await back.next()
      if (chunk.t !== 'file.chunk') throw new Error('no chunk')
      expect(chunk.offset).toBe(5)
      expect(new TextDecoder().decode(chunk.data)).toBe(' phone')
      await back.sendMessage({ t: 'file.ack', id: offer.id, offset: 11 })
      await back.sendMessage({ t: 'file.done', id: offer.id })
      expect(await job.done).toEqual({ ok: true })
    })

    it('fails after ten minutes without the phone', async () => {
      const { rig, phone, job, states } = await started()
      phone.close()
      await vi.waitFor(() => expect(states).toEqual(['waiting']))
      rig.timers.advance(TEN_MIN - 1)
      expect(await Promise.race([job.done, Promise.resolve('pending')])).toBe('pending')
      rig.timers.advance(1)
      expect(await job.done).toEqual({ ok: false, reason: 'phone did not return' })
      const back = phone.another()
      await back.handshake()
      await back.sendMessage({ t: 'clip.get', re: 'x' })
      expect(await back.next()).toMatchObject({ t: 'clip.value' })
    })

    it('fails on revoke while waiting', async () => {
      const { rig, phone, job, states } = await started()
      phone.close()
      await vi.waitFor(() => expect(states).toEqual(['waiting']))
      await rig.agent.revoke(phone.device.id)
      expect(await job.done).toEqual({ ok: false, reason: 'revoked' })
    })

    it('fails on revoke while the phone is still connected', async () => {
      const { rig, phone, job } = await started()
      await rig.agent.revoke(phone.device.id)
      expect(await job.done).toEqual({ ok: false, reason: 'revoked' })
    })

    it('fails when cancelled while waiting, and stops the clock', async () => {
      const { rig, phone, job, states } = await started()
      phone.close()
      await vi.waitFor(() => expect(states).toEqual(['waiting']))
      const before = rig.timers.pending
      await job.cancel()
      expect(await job.done).toEqual({ ok: false, reason: 'cancelled' })
      expect(rig.timers.pending).toBeLessThan(before)
      rig.timers.advance(TEN_MIN)
      const back = phone.another()
      await back.handshake()
      await back.sendMessage({ t: 'clip.get', re: 'x' })
      expect(await back.next()).toMatchObject({ t: 'clip.value' })
    })

    it('fails, and offers nothing, when the file changed in the meantime', async () => {
      const { phone, path, job, states } = await started('hello phone')
      phone.close()
      await vi.waitFor(() => expect(states).toEqual(['waiting']))
      const { writeFile, utimes } = await import('node:fs/promises')
      await writeFile(path, 'HELLO PHONE')
      await utimes(path, new Date(5_000), new Date(5_000))
      const back = phone.another()
      await back.handshake()
      expect(await job.done).toEqual({ ok: false, reason: 'file changed' })
      await back.sendMessage({ t: 'clip.get', re: 'x' })
      expect(await back.next()).toMatchObject({ t: 'clip.value', re: 'x' })
    })

    it('offers nothing to a phone that returns locked, then offers once it unlocks', async () => {
      const { rig, phone, job, states, offer } = await started()
      phone.close()
      await vi.waitFor(() => expect(states).toEqual(['waiting']))
      rig.timers.advance(10 * MIN - 1)
      const back = phone.another()
      expect(await back.handshake()).toMatchObject({ unlocked: true })
      await back.nextOfKind('file.offer')
      back.close()
      await vi.waitFor(() => expect(states).toEqual(['waiting', 'sending', 'waiting']))
      rig.timers.advance(9 * MIN)
      const locked = phone.another()
      expect(await locked.handshake()).toMatchObject({ unlocked: false })
      await locked.sendMessage({ t: 'clip.get', re: 'x' })
      expect(await locked.next()).toMatchObject({ t: 'error', code: 'locked' })
      expect(states).toEqual(['waiting', 'sending', 'waiting'])
      const { unlockChallenge } = await import('@copy-pasta/protocol')
      const challenge = toBase64Url(await unlockChallenge(locked.transcript ?? new Uint8Array()))
      await locked.sendMessage({
        t: 'unlock',
        assertion: await locked.passkey.assert(challenge, { counter: 9 }),
      })
      expect(await locked.nextOfKind('file.offer')).toEqual(offer)
      expect(await Promise.race([job.done, Promise.resolve('pending')])).toBe('pending')
    })

    it('keeps a transfer across a lock and resumes it after the next unlock', async () => {
      const { phone, job, states, offer } = await started()
      await phone.sendMessage({ t: 'lock' })
      await phone.nextOfKind('state')
      await vi.waitFor(() => expect(states).toEqual(['waiting']))
      expect(await Promise.race([job.done, Promise.resolve('pending')])).toBe('pending')
      const { unlockChallenge } = await import('@copy-pasta/protocol')
      const challenge = toBase64Url(await unlockChallenge(phone.transcript ?? new Uint8Array()))
      await phone.sendMessage({
        t: 'unlock',
        assertion: await phone.passkey.assert(challenge, { counter: 9 }),
      })
      expect(await phone.nextOfKind('state')).toMatchObject({ unlocked: true })
      expect(await phone.nextOfKind('file.offer')).toEqual(offer)
      expect(states).toEqual(['waiting', 'sending'])
    })

    it('keeps a transfer that was about to be offered to a session that closed first', async () => {
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => (release = resolve))
      const rig = await makeRig({
        wrapOpenSource: (open) => async (path) => {
          const opened = await open(path)
          return {
            ...opened,
            unchanged: async () => {
              await gate
              return opened.unchanged()
            },
          }
        },
      })
      const phone = await rig.addDevice()
      await phone.ready()
      const path = join(rig.dir, 'late.txt')
      const { writeFile } = await import('node:fs/promises')
      await writeFile(path, 'late file')
      const job = await rig.agent.sendFile(path)
      const states: string[] = []
      job.watch((state) => states.push(state))
      const offer = await phone.nextOfKind('file.offer')
      phone.close()
      await vi.waitFor(() => expect(states).toEqual(['waiting']))
      const back = phone.another()
      await back.handshake()
      back.close()
      release()
      const third = phone.another()
      await third.handshake()
      expect(await third.nextOfKind('file.offer')).toEqual(offer)
      expect(await Promise.race([job.done, Promise.resolve('pending')])).toBe('pending')
    })

    it('keeps the other held transfers of the device when one is cancelled', async () => {
      const { rig, phone, job, states, path } = await started()
      const second = await rig.agent.sendFile(path)
      phone.close()
      await vi.waitFor(() => expect(states).toEqual(['waiting']))
      await job.cancel()
      expect(await job.done).toEqual({ ok: false, reason: 'cancelled' })
      expect(await Promise.race([second.done, Promise.resolve('pending')])).toBe('pending')
      rig.timers.advance(10 * MIN)
      expect(await second.done).toEqual({ ok: false, reason: 'phone did not return' })
    })

    it('fails a held transfer it cannot check, and says why in the log', async () => {
      const rig = await makeRig({
        wrapOpenSource: (open) => async (path) => ({
          ...(await open(path)),
          unchanged: async () => {
            throw Object.assign(new Error('disk gone'), { code: 'EIO' })
          },
          close: async () => {
            throw new Error('close failed')
          },
        }),
      })
      const phone = await rig.addDevice()
      await phone.ready()
      const path = join(rig.dir, 'x.txt')
      const { writeFile } = await import('node:fs/promises')
      await writeFile(path, 'abc')
      const job = await rig.agent.sendFile(path)
      phone.close()
      await phone.another().handshake()
      expect(await job.done).toEqual({ ok: false, reason: 'error' })
      expect(rig.lines).toContain('file.resume_failed code=EIO')
    })

    it('can still be cancelled while the agent checks the file on the phone returns', async () => {
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => (release = resolve))
      let checking: () => void = () => undefined
      const started = new Promise<void>((resolve) => (checking = resolve))
      const rig = await makeRig({
        wrapOpenSource: (open) => async (path) => {
          const opened = await open(path)
          return {
            ...opened,
            unchanged: async () => {
              checking()
              await gate
              return opened.unchanged()
            },
          }
        },
      })
      const phone = await rig.addDevice()
      await phone.ready()
      const path = join(rig.dir, 'c.txt')
      const { writeFile } = await import('node:fs/promises')
      await writeFile(path, 'abc')
      const job = await rig.agent.sendFile(path)
      phone.close()
      const back = phone.another()
      await back.handshake()
      await started
      await job.cancel()
      expect(await job.done).toEqual({ ok: false, reason: 'cancelled' })
      release()
      await back.sendMessage({ t: 'clip.get', re: 'x' })
      expect(await back.next()).toMatchObject({ t: 'clip.value', re: 'x' })
    })

    it('fails every held transfer when the agent stops', async () => {
      const { rig, phone, job, states } = await started()
      phone.close()
      await vi.waitFor(() => expect(states).toEqual(['waiting']))
      rig.agent.stop()
      expect(await job.done).toEqual({ ok: false, reason: 'stopping' })
    })

    it('fails a held transfer whose device was revoked before the session finished ending', async () => {
      const { rig, phone, job } = await started()
      await rig.devices.remove(phone.device.id)
      phone.close()
      expect(await job.done).toEqual({ ok: false, reason: 'revoked' })
    })
  })

  it('cancels an outgoing transfer on request', async () => {
    const { rig, phone } = await unlocked()
    const path = join(rig.dir, 'x.txt')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(path, 'abc')
    const job = await rig.agent.sendFile(path)
    await job.cancel()
    expect(await phone.nextOfKind('file.cancel')).toMatchObject({ reason: 'cancelled' })
  })
})

describe('cleanup', () => {
  it('logs a code when releasing a part file fails while the session ends', async () => {
    const rig = await makeRig({
      wrapInbox: (inbox) => ({
        ...inbox,
        open: async (offer) => ({
          ...(await inbox.open(offer)),
          release: async () => {
            throw Object.assign(new Error('close failed'), { code: 'EIO' })
          },
        }),
      }),
    })
    const phone = await rig.addDevice()
    await phone.ready()
    const content = new TextEncoder().encode('abc')
    const id = randomId()
    await phone.sendMessage({
      t: 'file.offer',
      id,
      name: 'c.txt',
      size: 3,
      sha256: toBase64Url(await sha256(content)),
    })
    await phone.nextOfKind('file.ack')
    phone.close()
    await vi.waitFor(() => expect(rig.lines).toContain('session.cleanup_failed code=EIO'))
  })
})

describe('bad input from an authenticated phone', () => {
  it('ends the session on a tampered frame', async () => {
    const { rig, phone } = await unlocked()
    const frame = await phone.channel?.seal(encodeMessage({ t: 'clip.get', re: 'x' }))
    if (!frame) throw new Error('no frame')
    frame[frame.length - 1] = (frame[frame.length - 1] ?? 0) ^ 1
    phone.sendRaw(frame)
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
    expect(rig.clipboard.writes).toEqual([])
  })

  it('ends the session on a replayed frame', async () => {
    const { phone } = await unlocked()
    const frame = await phone.channel?.seal(encodeMessage({ t: 'clip.get', re: 'x' }))
    if (!frame) throw new Error('no frame')
    phone.sendRaw(frame)
    await phone.nextOfKind('clip.value')
    phone.sendRaw(frame)
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
  })

  it.each([
    ['JSON that is not a message', '{"t":"nope"}'],
    [
      'a message that only the agent may send',
      '{"t":"state","unlocked":false,"host":"x","terms":[]}',
    ],
    ['a message with an extra field', '{"t":"lock","extra":1}'],
    ['text that is not JSON', '{{'],
  ])('ends the session on %s', async (_name, json) => {
    const { phone } = await unlocked()
    const body = new Uint8Array([0, ...new TextEncoder().encode(json)])
    phone.sendRaw((await phone.channel?.seal(body)) ?? new Uint8Array())
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
  })

  it('ends the session on a frame that is not a sealed frame once ready', async () => {
    const { phone } = await unlocked()
    phone.sendControl({ t: 'hello' })
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
  })

  it('ends the session when the queue of waiting frames is full', async () => {
    const { rig, phone } = await unlocked()
    const frames: Uint8Array[] = []
    for (let i = 0; i < 300; i++) {
      frames.push(
        (await phone.channel?.seal(encodeMessage({ t: 'clip.get', re: `r${i}` }))) ??
          new Uint8Array(),
      )
    }
    for (const frame of frames) phone.sendRaw(frame)
    await vi.waitFor(() => expect(closed(rig, phone)).toBe(true))
    expect(rig.lines).toContain('session.end reason=flood device="My Pixel"')
  })

  it('accepts three full upload windows queued at once', async () => {
    const { rig, phone } = await unlocked()
    const frames: Uint8Array[] = []
    for (let i = 0; i < 12; i++) {
      const chunk = {
        t: 'file.chunk' as const,
        id: ID,
        offset: i * 256 * 1024,
        data: new Uint8Array(256 * 1024),
      }
      frames.push((await phone.channel?.seal(encodeMessage(chunk))) ?? new Uint8Array())
    }
    const queued = frames.reduce((sum, frame) => sum + frame.length, 0)
    expect(queued).toBeGreaterThan(3 * 1024 * 1024)
    for (const frame of frames) phone.sendRaw(frame)
    for (let i = 0; i < 12; i++) expect((await phone.nextOfKind('file.cancel')).id).toBe(ID)
    expect(closed(rig, phone)).toBe(false)
  })

  it('answers messages in the order they were sent', async () => {
    const { phone } = await unlocked()
    for (const re of ['a', 'b', 'c']) await phone.sendMessage({ t: 'clip.get', re })
    expect([(await phone.next()).t, (await phone.next()).t, (await phone.next()).t]).toEqual([
      'clip.value',
      'clip.value',
      'clip.value',
    ])
  })

  it('ends the session when sending fails', async () => {
    const { rig, phone } = await unlocked()
    rig.failPublish(true)
    await phone.sendMessage({ t: 'clip.get', re: 'x' })
    await vi.waitFor(() => expect(rig.agent.status().sessions).toBe(0))
    expect(rig.lines).toContain('session.send_failed code=Error')
  })

  it('ends the session when a message cannot be encoded', async () => {
    const { rig, phone } = await unlocked()
    await phone.sendMessage({ t: 'term.open', re: 't', shell: 'zsh', cols: 80, rows: 24 })
    await phone.nextOfKind('term.opened')
    await rig.terminals.sinks[0]?.output('not-an-id', 'x')
    expect(rig.lines).toContain('session.send_failed code=ProtocolError')
    expect(closed(rig, phone)).toBe(true)
  })

  it('does nothing for a message that arrives after the session ended', async () => {
    const { rig, phone } = await unlocked()
    const frame =
      (await phone.channel?.seal(encodeMessage({ t: 'clip.get', re: 'x' }))) ?? new Uint8Array()
    phone.close()
    phone.sendRaw(frame)
    await new Promise((resolve) => setImmediate(resolve))
    expect(rig.agent.status().sessions).toBe(0)
  })
})

const LINUX_SYSTEM: SystemInfo = {
  os: 'linux',
  power: ['shutdown', 'restart', 'sleep', 'hibernate', 'lock'],
  shells: ['zsh'],
}
const MAC_SYSTEM: SystemInfo = {
  os: 'darwin',
  power: ['shutdown', 'restart', 'sleep', 'lock'],
  shells: ['zsh'],
}

async function readyOn(system: SystemInfo): Promise<{ rig: Rig; phone: Phone }> {
  const rig = await makeRig({ system })
  const phone = await rig.addDevice()
  await phone.ready()
  return { rig, phone }
}

async function answerTo(phone: Phone, re: string) {
  for (let turn = 0; turn < 10; turn++) {
    const message = await phone.next()
    if ('re' in message && message.re === re) return message
  }
  throw new Error('no answer')
}

describe('the terminal text feature', () => {
  it('is listed, with the features hint, by an agent that has no other features', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    await phone.handshake()
    expect(await phone.unlock({ counter: 1 })).toMatchObject({ t: 'state', unlocked: true })
    expect(await phone.nextAny()).toEqual(FEATURES_HINT)
    await phone.sendMessage({ t: 'features.get', re: 'f' })
    expect(await phone.next()).toEqual({
      t: 'features.info',
      re: 'f',
      features: ['term.text', 'term.typed', ...DEVICE_FEATURES],
    })
  })

  it('comes after the other features of the laptop', async () => {
    const rig = await makeRig({ features: ['status', 'link'] })
    const phone = await rig.addDevice()
    await phone.ready()
    await phone.sendMessage({ t: 'features.get', re: 'f' })
    expect(await phone.nextOfKind('features.info')).toMatchObject({
      features: ['status', 'link', 'term.text', 'term.typed', ...DEVICE_FEATURES],
    })
  })

  it('is not announced while the phone is locked', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    expect(await phone.handshake()).toMatchObject({ t: 'state', unlocked: false })
    rig.agent.terminalsChanged()
    expect(await phone.nextAny()).toMatchObject({ t: 'state', unlocked: false })
    expect(JSON.stringify(rig.published)).not.toContain('cp-features')
  })
})

describe('system information', () => {
  it('sends no hint on WSL, so its traffic stays as it was', async () => {
    const { rig, phone } = await unlocked()
    await phone.sendMessage({ t: 'clip.history', re: 'h' })
    expect(await phone.next()).toMatchObject({ t: 'clip.list', re: 'h' })
    const sent = rig.published.filter((entry) => entry.conn === phone.key)
    expect(JSON.stringify(sent)).not.toContain('cp-system')
  })

  it('hints after the unlocked state on Linux and macOS, and again after every state', async () => {
    const { rig, phone } = await readyOn(LINUX_SYSTEM)
    expect(await phone.next()).toEqual(SYSTEM_HINT)
    rig.agent.terminalsChanged()
    expect(await phone.next()).toMatchObject({ t: 'state', unlocked: true })
    expect(await phone.next()).toEqual(SYSTEM_HINT)
  })

  it('hints nothing while locked', async () => {
    const rig = await makeRig({ system: MAC_SYSTEM })
    const phone = await rig.addDevice()
    expect(await phone.handshake()).toMatchObject({ t: 'state', unlocked: false })
    rig.agent.terminalsChanged()
    expect(await phone.next()).toMatchObject({ t: 'state', unlocked: false })
    expect(JSON.stringify(rig.published)).not.toContain('cp-system')
  })

  it.each([LINUX_SYSTEM, MAC_SYSTEM, WSL_SYSTEM])('answers sys.get on $os', async (system) => {
    const { phone } = await readyOn(system)
    await phone.sendMessage({ t: 'sys.get', re: 's' })
    const reply = await phone.nextOfKind('sys.info')
    expect(reply).toEqual({ t: 'sys.info', re: 's', ...system })
  })

  it('needs an unlocked phone for sys.get', async () => {
    const { phone } = await locked()
    await phone.sendMessage({ t: 'sys.get', re: 's' })
    expect(await phone.next()).toMatchObject({ code: 'locked', re: 's' })
  })

  it('does not count sys.get as use of the phone', async () => {
    const { rig, phone } = await readyOn(LINUX_SYSTEM)
    rig.timers.advance(14 * 60_000)
    await phone.sendMessage({ t: 'sys.get', re: 's' })
    await phone.nextOfKind('sys.info')
    rig.timers.advance(2 * 60_000)
    expect(rig.agent.devices()[0]?.unlocked).toBe(false)
  })
})

describe('power on a system without the action', () => {
  it('answers with an error and runs nothing', async () => {
    const { rig, phone } = await readyOn(MAC_SYSTEM)
    await phone.sendMessage({ t: 'power', re: 'p', action: 'hibernate' })
    expect(await phone.nextOfKind('error')).toEqual({
      t: 'error',
      code: 'unsupported',
      message: 'this laptop cannot do that',
      re: 'p',
    })
    expect(rig.power.performed).toEqual([])
  })

  it('still runs an action the system lists', async () => {
    const { rig, phone } = await readyOn(MAC_SYSTEM)
    await phone.sendMessage({ t: 'power', re: 'p', action: 'sleep' })
    expect(await answerTo(phone, 'p')).toEqual({ t: 'ok', re: 'p' })
    expect(rig.power.performed).toEqual(['sleep'])
  })
})

describe('features', () => {
  const BOTH = ['status', 'link']

  async function withFeatures(features: readonly string[], system?: SystemInfo) {
    const rig = await makeRig({ features, ...(system ? { system } : {}) })
    const phone = await rig.addDevice()
    await phone.ready()
    return { rig, phone }
  }

  it('hints on WSL after every unlocked state, and sends no system hint there', async () => {
    const { rig, phone } = await withFeatures(BOTH)
    expect(await phone.next()).toEqual(FEATURES_HINT)
    rig.agent.terminalsChanged()
    expect(await phone.next()).toMatchObject({ t: 'state', unlocked: true })
    expect(await phone.next()).toEqual(FEATURES_HINT)
    expect(JSON.stringify(rig.published)).not.toContain('cp-system')
  })

  it('sends both hints on Linux, the system hint first', async () => {
    const { phone } = await withFeatures(BOTH, LINUX_SYSTEM)
    expect(await phone.next()).toEqual(SYSTEM_HINT)
    expect(await phone.next()).toEqual(FEATURES_HINT)
  })

  it('hints nothing while locked', async () => {
    const rig = await makeRig({ features: BOTH })
    const phone = await rig.addDevice()
    expect(await phone.handshake()).toMatchObject({ t: 'state', unlocked: false })
    rig.agent.terminalsChanged()
    expect(await phone.next()).toMatchObject({ t: 'state', unlocked: false })
    expect(JSON.stringify(rig.published)).not.toContain('cp-features')
  })

  it('answers features.get with the list', async () => {
    const { phone } = await withFeatures(BOTH)
    await phone.sendMessage({ t: 'features.get', re: 'f' })
    expect(await phone.nextOfKind('features.info')).toEqual({
      t: 'features.info',
      re: 'f',
      features: [...BOTH, 'term.text', 'term.typed', ...DEVICE_FEATURES],
    })
  })

  it('looks at the Windows helper again before it lists the features', async () => {
    const { rig, phone } = await withFeatures(BOTH)
    rig.laptop.refreshAdds = ['unlock']
    await phone.sendMessage({ t: 'features.get', re: 'f' })
    expect(await phone.nextOfKind('features.info')).toMatchObject({
      features: [...BOTH, 'unlock', 'term.text', 'term.typed', ...DEVICE_FEATURES],
    })
    rig.laptop.refreshAdds = []
    await phone.sendMessage({ t: 'features.get', re: 'g' })
    expect(await phone.nextOfKind('features.info')).toMatchObject({
      features: [...BOTH, 'term.text', 'term.typed', ...DEVICE_FEATURES],
    })
    expect(rig.laptop.refreshes).toBe(2)
  })

  it('needs an unlocked phone for every feature request', async () => {
    const { phone } = await locked()
    for (const request of [
      { t: 'features.get', re: 'a' },
      { t: 'status.get', re: 'b' },
      { t: 'link.open', re: 'c', url: 'https://example.com/' },
    ] as const) {
      await phone.sendMessage(request)
      expect(await phone.next()).toMatchObject({ code: 'locked', re: request.re })
    }
  })

  describe('status', () => {
    it('answers status.get with the battery and the uptime', async () => {
      const { phone } = await withFeatures(BOTH)
      await phone.sendMessage({ t: 'status.get', re: 's' })
      expect(await phone.nextOfKind('status.info')).toEqual({
        t: 'status.info',
        re: 's',
        uptime: 172_800,
        battery: { percent: 34, charging: true },
      })
    })

    it('does not count polling as use of the phone, so the unlock still ends', async () => {
      const { rig, phone } = await withFeatures(BOTH)
      for (let minute = 0; minute < 16; minute++) {
        rig.timers.advance(MIN)
        await phone.sendMessage({ t: 'features.get', re: `f${minute}` })
        await phone.sendMessage({ t: 'status.get', re: `s${minute}` })
      }
      expect(rig.agent.devices()[0]?.unlocked).toBe(false)
    })

    it('drops the answer when the unlock ends first', async () => {
      const { rig, phone } = await withFeatures(BOTH)
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      rig.laptop.status.read = async () => {
        await gate
        return rig.laptop.statusValue
      }
      await phone.sendMessage({ t: 'status.get', re: 's' })
      rig.timers.advance(16 * MIN)
      await phone.nextOfKind('state')
      release()
      await phone.sendMessage({ t: 'clip.get', re: 'x' })
      expect(await phone.next()).toMatchObject({ code: 'locked' })
      expect(JSON.stringify(rig.published)).not.toContain('status.info')
    })

    it('answers an error and keeps the session when the read fails', async () => {
      const { rig, phone } = await withFeatures(BOTH)
      rig.laptop.statusFailure = Object.assign(new Error('x'), { code: 'EBROKEN' })
      await phone.sendMessage({ t: 'status.get', re: 's' })
      expect(await phone.nextOfKind('error')).toMatchObject({ code: 'failed', re: 's' })
      expect(rig.lines).toContain('status.failed code=EBROKEN')
      expect(closed(rig, phone)).toBe(false)
    })

    it.each([[[]], [['link']]])('refuses it when the laptop lists %j', async (features) => {
      const { rig, phone } = await withFeatures(features)
      await phone.sendMessage({ t: 'status.get', re: 's' })
      expect(await phone.nextOfKind('error')).toMatchObject({ code: 'unsupported', re: 's' })
      expect(rig.laptop.reads).toBe(0)
    })
  })

  describe('open a link', () => {
    it('opens the serialized link, answers ok and logs only the host', async () => {
      const { rig, phone } = await withFeatures(BOTH)
      await phone.sendMessage({
        t: 'link.open',
        re: 'l',
        url: 'HTTPS://Example.com:8443/secret/path?token=abc#frag',
      })
      expect(await answerTo(phone, 'l')).toEqual({ t: 'ok', re: 'l' })
      expect(rig.laptop.opened).toEqual(['https://example.com:8443/secret/path?token=abc#frag'])
      expect(rig.lines).toContain('link.opened host=example.com:8443 device="My Pixel"')
      expect(rig.lines.join('\n')).not.toMatch(/secret|token|abc/)
    })

    it('counts as use of the phone', async () => {
      const { rig, phone } = await withFeatures(BOTH)
      for (let i = 0; i < 3; i++) {
        rig.timers.advance(10 * MIN)
        await phone.sendMessage({ t: 'link.open', re: `l${i}`, url: 'https://example.com/' })
        await answerTo(phone, `l${i}`)
      }
      expect(rig.agent.devices()[0]?.unlocked).toBe(true)
    })

    it('answers an error and logs no URL when the opener fails', async () => {
      const { rig, phone } = await withFeatures(BOTH)
      rig.laptop.linkFailure = Object.assign(new Error('https://example.com/secret'), {
        code: 'ENOENT',
      })
      await phone.sendMessage({ t: 'link.open', re: 'l', url: 'https://example.com/secret' })
      expect(await answerTo(phone, 'l')).toMatchObject({ code: 'failed' })
      expect(rig.lines).toContain('link.failed code=ENOENT')
      expect(rig.lines.join('\n')).not.toContain('secret')
      expect(closed(rig, phone)).toBe(false)
    })

    it.each([[[]], [['status']]])('refuses it when the laptop lists %j', async (features) => {
      const { rig, phone } = await withFeatures(features)
      await phone.sendMessage({ t: 'link.open', re: 'l', url: 'https://example.com/' })
      expect(await phone.nextOfKind('error')).toMatchObject({ code: 'unsupported', re: 'l' })
      expect(rig.laptop.opened).toEqual([])
    })

    it.each([
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://user:pass@example.com/',
      'not a link',
      `https://example.com/${'a'.repeat(2048)}`,
    ])('ends the session for %s and opens nothing', async (url) => {
      const { rig, phone } = await withFeatures(BOTH)
      const body = new TextEncoder().encode(JSON.stringify({ t: 'link.open', re: 'l', url }))
      phone.sendRaw((await phone.channel?.seal(new Uint8Array([0, ...body]))) ?? new Uint8Array())
      for (let turn = 0; turn < 3 && !closed(rig, phone); turn++) await phone.nextRaw()
      expect(closed(rig, phone)).toBe(true)
      expect(rig.laptop.opened).toEqual([])
    })
  })
})
