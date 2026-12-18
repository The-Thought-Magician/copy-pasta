import { randomBytes, toHex } from '@copy-pasta/protocol'
import { describe, expect, it, vi } from 'vitest'
import { makeRig, type Phone, type Rig } from '../test/rig.ts'

const SECOND = 1000
const MIN = 60 * SECOND

function closes(rig: Rig, key: string): number {
  return rig.published.filter((p) => p.conn === key && p.message.event === 'close').length
}

describe('handshake', () => {
  it('answers a good handshake with a locked state', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    const state = await phone.handshake()
    expect(state).toEqual({ t: 'state', unlocked: false, host: 'laptop', terms: [] })
    expect(rig.lines).toContain('session.ready device="My Pixel"')
  })

  it('closes a connection for a device it does not know', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    await rig.devices.remove(phone.device.id)
    phone.open()
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
  })

  it('closes a connection whose sub is not a live pairing offer', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    phone.open('pair:AAAAAAAAAAAAAAAAAAAAAA')
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
  })

  it('closes when the hello names another device than the sub', async () => {
    const rig = await makeRig()
    const a = await rig.addDevice('A')
    const b = await rig.addDevice('B')
    a.open(`device:${a.device.id}`)
    const { startPhone } = await import('@copy-pasta/protocol')
    const hello = (await startPhone(b.identity, rig.identity.publicKey, b.device.id)).hello
    a.sendControl(hello)
    expect(await a.nextRaw()).toEqual({ event: 'close' })
  })

  it.each([
    [
      'not a control frame',
      new Uint8Array([
        1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18,
        19, 20, 21,
      ]),
    ],
    ['an empty frame', new Uint8Array(0)],
    ['control JSON that is not a hello', new TextEncoder().encode('\u0000{"t":"nope"}')],
    ['text that is not JSON', new TextEncoder().encode('\u0000{{')],
  ])('closes on %s as the first frame', async (_name, frame) => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    phone.open()
    phone.sendRaw(frame)
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
  })

  it('closes when the finish signature is wrong, and does not disturb a live session', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    await phone.ready()
    const attacker = phone.another()
    const { startPhone, generateIdentity } = await import('@copy-pasta/protocol')
    attacker.open()
    const stranger = await generateIdentity()
    const hs = await startPhone(stranger, rig.identity.publicKey, phone.device.id)
    attacker.sendControl(hs.hello)
    const welcome = await attacker.nextRaw()
    expect(welcome.event).toBe('data')
    attacker.sendControl({ t: 'finish', sig: 'A'.repeat(86) })
    expect(await attacker.nextRaw()).toEqual({ event: 'close' })
    expect(closes(rig, phone.key)).toBe(0)
    await phone.sendMessage({ t: 'clip.get', re: 'r1' })
    expect((await phone.next()).t).toBe('clip.value')
  })

  it('closes a sealed frame sent before the handshake finished', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    phone.open()
    phone.sendRaw(new Uint8Array(40).fill(1))
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
  })

  it('closes when the device is revoked between hello and finish', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    phone.open()
    const { startPhone, decodeFrame } = await import('@copy-pasta/protocol')
    const hs = await startPhone(phone.identity, rig.identity.publicKey, phone.device.id)
    phone.sendControl(hs.hello)
    const welcome = await phone.nextRaw()
    if (welcome.event !== 'data') throw new Error('no welcome')
    const frame = decodeFrame(welcome.data)
    if (frame.kind !== 0) throw new Error('not control')
    const done = await hs.finish(frame.value)
    await rig.devices.remove(phone.device.id)
    phone.sendControl(done.message)
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
  })

  it('closes a connection that has not finished in 15 seconds', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    phone.open()
    rig.timers.advance(15 * SECOND - 1)
    expect(closes(rig, phone.key)).toBe(0)
    rig.timers.advance(1)
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
    expect(rig.lines).toContain('session.end reason="handshake timeout" device="My Pixel"')
  })

  it('does not time out a connection that finished', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    await phone.handshake()
    rig.timers.advance(60 * SECOND)
    expect(closes(rig, phone.key)).toBe(0)
  })

  it('handles a frame that arrives right after finish, before the agent is done', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    phone.open()
    const { startPhone, decodeFrame } = await import('@copy-pasta/protocol')
    const hs = await startPhone(phone.identity, rig.identity.publicKey, phone.device.id)
    phone.sendControl(hs.hello)
    const welcome = await phone.nextRaw()
    if (welcome.event !== 'data') throw new Error('no welcome')
    const frame = decodeFrame(welcome.data)
    if (frame.kind !== 0) throw new Error('not control')
    const done = await hs.finish(frame.value)
    phone.channel = done.channel
    phone.transcript = done.transcript
    phone.sendControl(done.message)
    await phone.sendMessage({ t: 'clip.get', re: 'early' })
    expect((await phone.next()).t).toBe('state')
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'locked', re: 'early' })
  })
})

describe('connections', () => {
  it('answers data for a connection it does not know with one close', async () => {
    const rig = await makeRig()
    const stray = randomBytes(16)
    rig.agent.onBus({ event: 'data', conn: stray, data: new Uint8Array([1, 2, 3]) })
    rig.agent.onBus({ event: 'data', conn: stray, data: new Uint8Array([1, 2, 3]) })
    await rig.nextPublished(toHex(stray), 0)
    expect(rig.published.filter((p) => p.conn === toHex(stray))).toEqual([
      { conn: toHex(stray), message: { event: 'close' } },
    ])
  })

  it('forgets old unknown connections so the memory stays bounded', async () => {
    const rig = await makeRig()
    const first = randomBytes(16)
    rig.agent.onBus({ event: 'data', conn: first, data: new Uint8Array([1]) })
    for (let i = 0; i < 1100; i++) {
      rig.agent.onBus({ event: 'data', conn: randomBytes(16), data: new Uint8Array([1]) })
    }
    rig.agent.onBus({ event: 'data', conn: first, data: new Uint8Array([1]) })
    expect(rig.published.filter((p) => p.conn === toHex(first))).toHaveLength(2)
  })

  it('still refuses an unknown connection when the close cannot be published', async () => {
    const rig = await makeRig()
    rig.failPublish(true)
    rig.agent.onBus({ event: 'data', conn: randomBytes(16), data: new Uint8Array([1]) })
    await new Promise((resolve) => setImmediate(resolve))
    expect(rig.lines).toContain('conn.closed reason="unknown connection"')
  })

  it('does not echo a close back when the relay closes a connection', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    await phone.handshake()
    phone.close()
    expect(closes(rig, phone.key)).toBe(0)
    await phone.sendMessage({ t: 'clip.get', re: 'x' })
    await rig.nextPublished(phone.key, phone.seen)
    expect(closes(rig, phone.key)).toBe(1)
  })

  it('ends an existing session when the same connection id opens again', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    await phone.handshake()
    phone.open()
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
    expect(rig.agent.status().sessions).toBe(0)
  })

  it('refuses connections beyond the cap and takes new ones after one ends', async () => {
    const rig = await makeRig({ maxConnections: 2 })
    const phones: Phone[] = []
    for (let i = 0; i < 3; i++) phones.push(await rig.addDevice(`p${i}`))
    const [a, b, c] = phones
    if (!a || !b || !c) throw new Error('phones')
    a.open()
    b.open()
    c.open()
    expect(await c.nextRaw()).toEqual({ event: 'close' })
    expect(rig.agent.status().sessions).toBe(2)
    a.close()
    c.seen = 1
    c.open()
    rig.timers.advance(1)
    expect(rig.agent.status().sessions).toBe(2)
  })

  it('ends the oldest unfinished connection of a device when it opens a fifth', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    const stalled = [phone.another(), phone.another(), phone.another(), phone.another()]
    for (const p of stalled) p.open()
    expect(rig.agent.status().sessions).toBe(4)
    const fifth = phone.another()
    await fifth.handshake()
    expect(await stalled[0]?.nextRaw()).toEqual({ event: 'close' })
    expect(rig.lines).toContain(
      'session.end reason="replaced by a newer connection" device="My Pixel"',
    )
    for (const p of stalled.slice(1)) expect(closes(rig, p.key)).toBe(0)
    expect(closes(rig, fifth.key)).toBe(0)
    expect(rig.agent.status().sessions).toBe(4)
  })

  it('lets a phone that reconnects quickly get in each time', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    for (let i = 0; i < 10; i++) phone.another().open()
    const last = phone.another()
    expect(await last.handshake()).toMatchObject({ t: 'state' })
    expect(rig.agent.status().sessions).toBe(4)
  })

  it('never ends a finished connection to make room', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    await phone.handshake()
    const idle = [phone.another(), phone.another(), phone.another()]
    for (const p of idle) p.open()
    phone.another().open()
    expect(closes(rig, phone.key)).toBe(0)
    expect(await idle[0]?.nextRaw()).toEqual({ event: 'close' })
    await phone.sendMessage({ t: 'clip.get', re: 'x' })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'locked', re: 'x' })
  })

  it('does not let one device take the slots of another', async () => {
    const rig = await makeRig({ maxConnections: 5 })
    const a = await rig.addDevice('A')
    const b = await rig.addDevice('B')
    for (let i = 0; i < 8; i++) a.another().open()
    expect(rig.agent.status().sessions).toBe(4)
    b.open()
    expect(closes(rig, b.key)).toBe(0)
    expect(rig.agent.status().sessions).toBe(5)
  })

  it('ends a connection that floods it with frames', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    phone.open()
    for (let i = 0; i < 400; i++) phone.sendRaw(new Uint8Array([0]))
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
    expect(rig.lines).toContain('session.end reason=flood device="My Pixel"')
  })

  it('ends a connection whose queued frames hold too many bytes', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    phone.open()
    for (let i = 0; i < 20; i++) phone.sendRaw(new Uint8Array(290 * 1024).fill(0))
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
    expect(rig.lines).toContain('session.end reason=flood device="My Pixel"')
  })

  it('ends every session when the subscription drops', async () => {
    const rig = await makeRig()
    const a = await rig.addDevice('A')
    const b = await rig.addDevice('B')
    await a.handshake()
    await b.handshake()
    rig.agent.onDrop()
    expect(await a.nextRaw()).toEqual({ event: 'close' })
    expect(await b.nextRaw()).toEqual({ event: 'close' })
    expect(rig.agent.status().sessions).toBe(0)
  })

  it('stop ends every session', async () => {
    const rig = await makeRig()
    const a = await rig.addDevice('A')
    await a.handshake()
    rig.agent.stop()
    expect(await a.nextRaw()).toEqual({ event: 'close' })
  })

  it('ends a session when publishing fails, even if the close cannot be published either', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    phone.open()
    rig.failPublish(true)
    const { startPhone } = await import('@copy-pasta/protocol')
    const hs = await startPhone(phone.identity, rig.identity.publicKey, phone.device.id)
    phone.sendControl(hs.hello)
    await vi.waitFor(() => expect(rig.agent.status().sessions).toBe(0))
    expect(rig.lines).toContain('session.end reason=error device="My Pixel"')
  })
})

describe('one session per device', () => {
  it('replaces the older session after the newer one proves its key', async () => {
    const rig = await makeRig()
    const first = await rig.addDevice()
    await first.handshake()
    const second = first.another()
    await second.handshake()
    expect(await first.nextRaw()).toEqual({ event: 'close' })
    expect(closes(rig, second.key)).toBe(0)
    expect(rig.agent.status().sessions).toBe(1)
  })

  it('starts the newer session unlocked when the unlock window is still open', async () => {
    const rig = await makeRig()
    const first = await rig.addDevice()
    await first.ready()
    const second = first.another()
    const state = await second.handshake()
    expect(state).toMatchObject({ t: 'state', unlocked: true, host: 'laptop' })
    await second.sendMessage({ t: 'clip.get', re: 'r' })
    expect((await second.next()).t).toBe('clip.value')
  })

  it('starts locked again after the window ended', async () => {
    const rig = await makeRig()
    const first = await rig.addDevice()
    await first.ready()
    rig.timers.advance(15 * MIN)
    const second = first.another()
    expect(await second.handshake()).toMatchObject({ unlocked: false })
  })
})

describe('revoke', () => {
  it('ends the live session and the unlock window and forgets the device', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    await phone.ready()
    expect(await rig.agent.revoke(phone.device.id)).toBe(true)
    expect(await phone.nextRaw()).toEqual({ event: 'close' })
    expect(rig.devices.get(phone.device.id)).toBeUndefined()
    const again = phone.another()
    again.open()
    expect(await again.nextRaw()).toEqual({ event: 'close' })
  })

  it('does not leave the window open for a device paired again under the same id', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    await phone.ready()
    await rig.agent.revoke(phone.device.id)
    await rig.devices.add(phone.device)
    const again = phone.another()
    expect(await again.handshake()).toMatchObject({ unlocked: false })
  })

  it('returns false for a device it does not know', async () => {
    const rig = await makeRig()
    expect(await rig.agent.revoke('nope')).toBe(false)
  })

  it('revokes a device that has no live session', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    expect(await rig.agent.revoke(phone.device.id)).toBe(true)
  })
})

describe('status and devices', () => {
  it('lists devices with their connection and unlock state', async () => {
    const rig = await makeRig()
    const a = await rig.addDevice('A')
    const b = await rig.addDevice('B')
    await rig.addDevice('C')
    await a.ready()
    await b.handshake()
    const list = rig.agent.devices()
    expect(list.map((d) => [d.name, d.connected, d.unlocked])).toEqual([
      ['A', true, true],
      ['B', true, false],
      ['C', false, false],
    ])
    expect(rig.agent.status()).toEqual({ sessions: 2, unlocked: 1, terminals: 0, notes: [] })
  })
})

describe('the laptop notes in status', () => {
  it('passes on why a feature is off', async () => {
    const rig = await makeRig({ features: ['status'] })
    rig.laptop.noteList = ['screen and input are off: grim not found']
    expect(rig.agent.status().notes).toEqual(['screen and input are off: grim not found'])
  })
})

describe('sending from the laptop', () => {
  it('refuses when no phone is connected and unlocked', async () => {
    const rig = await makeRig()
    await expect(rig.agent.sendText('hi', false)).rejects.toThrow(
      'no phone is connected and unlocked',
    )
    await expect(rig.agent.sendFile('/nonexistent')).rejects.toThrow(
      'no phone is connected and unlocked',
    )
    const phone = await rig.addDevice()
    await phone.handshake()
    await expect(rig.agent.sendText('hi', false)).rejects.toThrow(
      'no phone is connected and unlocked',
    )
  })

  it('sends text to the unlocked phone, marking passwords', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice('Pixel')
    await phone.ready()
    expect(await rig.agent.sendText('hello \u{1f600}', false)).toBe('Pixel')
    expect(await phone.next()).toEqual({ t: 'clip.value', text: 'hello \u{1f600}', secret: false })
    await rig.agent.sendText('hunter2', true)
    expect(await phone.next()).toEqual({ t: 'clip.value', text: 'hunter2', secret: true })
  })

  it('refuses text over 64 KiB, or text that grows past the frame limit once escaped', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    await phone.ready()
    await expect(rig.agent.sendText('x'.repeat(64 * 1024 + 1), false)).rejects.toThrow(
      'text is too large to send',
    )
    await expect(rig.agent.sendText('\u0001'.repeat(60 * 1024), false)).rejects.toThrow(
      'text is too large to send',
    )
  })

  it('prefers the phone that unlocked most recently', async () => {
    const rig = await makeRig()
    const a = await rig.addDevice('A')
    const b = await rig.addDevice('B')
    await a.ready()
    await b.ready()
    expect(await rig.agent.sendText('x', false)).toBe('B')
  })
})

describe('terminal changes', () => {
  it('sends the new terminal list to every connected phone', async () => {
    const rig = await makeRig()
    const a = await rig.addDevice('A')
    const b = await rig.addDevice('B')
    await a.ready()
    await b.handshake()
    rig.terminals.terms.push({ id: 'AAAAAAAAAAAAAAAAAAAAAA', shell: 'zsh' })
    rig.agent.terminalsChanged()
    expect(await a.nextOfKind('state')).toMatchObject({
      unlocked: true,
      terms: [{ id: 'AAAAAAAAAAAAAAAAAAAAAA', shell: 'zsh' }],
    })
    expect(await b.nextOfKind('state')).toEqual({
      t: 'state',
      unlocked: false,
      host: 'laptop',
      terms: [],
    })
  })
})

describe('unlock window ending', () => {
  it('detaches terminals and tells the phone it is locked again', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    await phone.ready()
    await phone.sendMessage({
      t: 'term.attach',
      re: 'a',
      id: 'AAAAAAAAAAAAAAAAAAAAAA',
      cols: 80,
      rows: 24,
    })
    await phone.nextOfKind('ok')
    rig.timers.advance(15 * MIN)
    expect(await phone.nextOfKind('state')).toEqual({
      t: 'state',
      unlocked: false,
      host: 'laptop',
      terms: [],
    })
    expect(rig.terminals.attachments[0]?.detaches).toBe(1)
  })

  it('ignores the end of a window for a device with no session', async () => {
    const rig = await makeRig()
    const phone = await rig.addDevice()
    await phone.ready()
    phone.close()
    rig.timers.advance(15 * MIN)
    expect(rig.agent.status().sessions).toBe(0)
  })
})

describe('pairing connections', () => {
  async function offering(rig: Rig, confirm: Promise<boolean> | boolean = true) {
    const shown: { url: string }[] = []
    const asked: { name: string; code: string }[] = []
    const job = await rig.agent.pair({
      show: (offer) => shown.push(offer),
      confirm: async (info) => {
        asked.push(info)
        return confirm
      },
    })
    const { parseOffer } = await import('@copy-pasta/protocol')
    const offer = parseOffer(shown[0]?.url ?? '', rig.timers.now())
    return { job, offer, asked }
  }

  it('pairs a phone over a pair connection and then closes it', async () => {
    const rig = await makeRig()
    const { job, offer } = await offering(rig)
    const { attemptPairing } = await import('../test/phone.ts')
    const phone = await attemptPairing(offer, {
      origin: 'https://paste.example.com',
      rpId: 'paste.example.com',
    })
    const conn = randomBytes(16)
    const key = toHex(conn)
    rig.agent.onBus({ event: 'open', conn, sub: `pair:${offer.id}` })
    rig.agent.onBus({
      event: 'data',
      conn,
      data: new TextEncoder().encode(`\u0000${JSON.stringify(phone.message)}`),
    })
    const reply = await rig.nextPublished(key, 0)
    if (reply.event !== 'data') throw new Error('no reply')
    const { decodeFrame } = await import('@copy-pasta/protocol')
    const frame = decodeFrame(reply.data)
    if (frame.kind !== 0) throw new Error('not control')
    const accepted = await phone.accept(frame.value)
    expect(accepted.ok).toBe(true)
    expect(await rig.nextPublished(key, 1)).toEqual({ event: 'close' })
    expect((await job.result).ok).toBe(true)
    expect(rig.devices.list()).toHaveLength(1)
  })

  it('refuses a fifth connection instead of ending pairings that have started', async () => {
    const rig = await makeRig()
    const { offer } = await offering(rig, new Promise<boolean>(() => undefined))
    const { attemptPairing } = await import('../test/phone.ts')
    const phone = await attemptPairing(offer, {
      origin: 'https://paste.example.com',
      rpId: 'paste.example.com',
    })
    const data = new TextEncoder().encode(`\u0000${JSON.stringify(phone.message)}`)
    const conns = [0, 1, 2, 3].map(() => randomBytes(16))
    for (const conn of conns) {
      rig.agent.onBus({ event: 'open', conn, sub: `pair:${offer.id}` })
      rig.agent.onBus({ event: 'data', conn, data })
    }
    const extra = randomBytes(16)
    rig.agent.onBus({ event: 'open', conn: extra, sub: `pair:${offer.id}` })
    expect(closes(rig, toHex(extra))).toBe(1)
    for (const conn of conns) expect(closes(rig, toHex(conn))).toBe(0)
    expect(rig.agent.status().sessions).toBe(4)
  })

  it('does not time the connection out while the owner decides', async () => {
    const rig = await makeRig()
    let release: (yes: boolean) => void = () => undefined
    const { offer, asked } = await offering(
      rig,
      new Promise<boolean>((resolve) => (release = resolve)),
    )
    const { attemptPairing } = await import('../test/phone.ts')
    const phone = await attemptPairing(offer, {
      origin: 'https://paste.example.com',
      rpId: 'paste.example.com',
    })
    const conn = randomBytes(16)
    rig.agent.onBus({ event: 'open', conn, sub: `pair:${offer.id}` })
    rig.agent.onBus({
      event: 'data',
      conn,
      data: new TextEncoder().encode(`\u0000${JSON.stringify(phone.message)}`),
    })
    await vi.waitFor(() => expect(asked).toHaveLength(1))
    rig.timers.advance(60 * SECOND)
    expect(closes(rig, toHex(conn))).toBe(0)
    release(true)
    await rig.nextPublished(toHex(conn), 0)
  })

  it('saves nothing when the phone disconnects while the owner decides', async () => {
    const rig = await makeRig()
    let release: (yes: boolean) => void = () => undefined
    const { job, offer, asked } = await offering(
      rig,
      new Promise<boolean>((resolve) => (release = resolve)),
    )
    const { attemptPairing } = await import('../test/phone.ts')
    const phone = await attemptPairing(offer, {
      origin: 'https://paste.example.com',
      rpId: 'paste.example.com',
    })
    const conn = randomBytes(16)
    rig.agent.onBus({ event: 'open', conn, sub: `pair:${offer.id}` })
    rig.agent.onBus({
      event: 'data',
      conn,
      data: new TextEncoder().encode(`\u0000${JSON.stringify(phone.message)}`),
    })
    await vi.waitFor(() => expect(asked).toHaveLength(1))
    rig.agent.onBus({ event: 'close', conn })
    release(true)
    expect((await job.result).ok).toBe(false)
    expect(rig.devices.list()).toEqual([])
  })

  it('closes a pair connection that sends something that is not a pairing request', async () => {
    const rig = await makeRig()
    const { offer, job } = await offering(rig)
    const conn = randomBytes(16)
    rig.agent.onBus({ event: 'open', conn, sub: `pair:${offer.id}` })
    rig.agent.onBus({
      event: 'data',
      conn,
      data: new TextEncoder().encode('\u0000{"t":"pair","box":"AAAA"}'),
    })
    expect(await rig.nextPublished(toHex(conn), 0)).toEqual({ event: 'close' })
    job.cancel()
  })

  it.each([
    ['a sealed frame', new Uint8Array([1, 2, 3])],
    ['a control message of another kind', new TextEncoder().encode('\u0000{"t":"hello"}')],
  ])('closes a pair connection that sends %s', async (_name, data) => {
    const rig = await makeRig()
    const { offer, job } = await offering(rig)
    const conn = randomBytes(16)
    rig.agent.onBus({ event: 'open', conn, sub: `pair:${offer.id}` })
    rig.agent.onBus({ event: 'data', conn, data })
    expect(await rig.nextPublished(toHex(conn), 0)).toEqual({ event: 'close' })
    job.cancel()
  })

  it('closes a pair connection once the offer was used', async () => {
    const rig = await makeRig()
    const { offer, job } = await offering(rig, false)
    const { attemptPairing } = await import('../test/phone.ts')
    const phone = await attemptPairing(offer, {
      origin: 'https://paste.example.com',
      rpId: 'paste.example.com',
    })
    const conn = randomBytes(16)
    rig.agent.onBus({ event: 'open', conn, sub: `pair:${offer.id}` })
    rig.agent.onBus({
      event: 'data',
      conn,
      data: new TextEncoder().encode(`\u0000${JSON.stringify(phone.message)}`),
    })
    await job.result
    const late = randomBytes(16)
    rig.agent.onBus({ event: 'open', conn: late, sub: `pair:${offer.id}` })
    expect(await rig.nextPublished(toHex(late), 0)).toEqual({ event: 'close' })
  })
})
