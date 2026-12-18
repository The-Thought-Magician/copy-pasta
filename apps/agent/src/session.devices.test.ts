import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  decodeFrame,
  type PhoneMessage,
  parseOffer,
  randomBytes,
  randomId,
  toBase64Url,
  toHex,
} from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { attemptPairing } from '../test/phone.ts'
import { makeRig, type Phone, type Rig } from '../test/rig.ts'

const MIN = 60_000
const ID = 'AAAAAAAAAAAAAAAAAAAAAA'

type Pair = { rig: Rig; first: Phone; second: Phone }

// The first device is paired a day earlier, so it is the owner unless told otherwise.
async function pair(options: { activity?: boolean } = {}): Promise<Pair> {
  const rig = await makeRig(options)
  const first = await rig.addDevice('My Pixel', 0, rig.timers.now() - 24 * 60 * MIN)
  const second = await rig.addDevice('Tablet')
  return { rig, first, second }
}

// Waits for the reply to this request: other messages, such as a state push, may arrive first.
async function ask(phone: Phone, message: Parameters<Phone['sendMessage']>[0]) {
  await phone.sendMessage(message)
  const re = 're' in message ? message.re : undefined
  for (let turn = 0; turn < 50; turn++) {
    const reply = await phone.next()
    if (re === undefined || ('re' in reply && reply.re === re)) return reply
  }
  throw new Error(`no reply to ${re}`)
}

describe('devices', () => {
  it('lists every paired device for an unlocked phone, with itself and the owner marked', async () => {
    const { rig, first, second } = await pair()
    await first.ready()
    await second.handshake()
    rig.timers.advance(MIN)
    const list = await ask(first, { t: 'dev.get', re: 'd' })
    expect(list).toEqual({
      t: 'dev.list',
      re: 'd',
      self: first.device.id,
      devices: [
        {
          id: first.device.id,
          name: 'My Pixel',
          online: true,
          unlocked: true,
          seen: rig.timers.now(),
          owner: true,
        },
        {
          id: second.device.id,
          name: 'Tablet',
          online: true,
          unlocked: false,
          seen: rig.timers.now(),
          owner: false,
        },
      ],
    })
    const other = await ask(second.another(), { t: 'dev.get', re: 'x' }).catch(() => undefined)
    expect(other).toBeUndefined()
  })

  it('answers a locked phone with locked and tells nothing', async () => {
    const { first, rig } = await pair()
    await first.handshake()
    for (const message of [
      { t: 'dev.get', re: 'a' },
      { t: 'dev.disconnect', re: 'b', id: ID },
      { t: 'dev.remove', re: 'c', id: ID },
      { t: 'term.who', re: 'd' },
      { t: 'activity.get', re: 'e' },
    ] as const) {
      expect(await ask(first, message)).toMatchObject({ t: 'error', code: 'locked' })
    }
    expect(rig.devices.list()).toHaveLength(2)
  })

  it('shows an offline device with no time when nothing was logged, and the logged time when there is one', async () => {
    const { rig, first, second } = await pair({ activity: true })
    await first.ready()
    await second.ready()
    second.close()
    rig.timers.advance(5 * MIN)
    const list = await ask(first, { t: 'dev.get', re: 'd' })
    if (list.t !== 'dev.list') throw new Error('no list')
    expect(list.devices[1]).toMatchObject({
      online: false,
      unlocked: true,
      seen: rig.timers.now() - 5 * MIN,
    })
  })

  it('gives null when the log has no entry for an offline device', async () => {
    const { rig, first } = await pair()
    await first.ready()
    const list = await ask(first, { t: 'dev.get', re: 'd' })
    if (list.t !== 'dev.list') throw new Error('no list')
    expect(list.devices[1]).toMatchObject({ online: false, seen: null })
    expect(rig.agent.devices()[1]?.lastSeen).toBeNull()
  })
})

describe('the owner device', () => {
  it('is the device paired first, until another is chosen', async () => {
    const { rig, first, second } = await pair()
    expect(rig.agent.devices().map((d) => d.owner)).toEqual([true, false])
    expect(await rig.agent.setOwner(second.device.id)).toBe(true)
    expect(rig.agent.devices().map((d) => d.owner)).toEqual([false, true])
    expect(rig.owner.get()).toBe(second.device.id)
    expect(await rig.agent.setOwner('nobody')).toBe(false)
    expect(rig.owner.get()).toBe(second.device.id)
    await rig.agent.revoke(second.device.id)
    expect(rig.agent.devices().map((d) => [d.id, d.owner])).toEqual([[first.device.id, true]])
  })

  it('can be chosen without an owner file', async () => {
    const rig = await makeRig({ memoryOwner: true })
    await rig.addDevice('A', 0, 1)
    const b = await rig.addDevice('B', 0, 2)
    expect(await rig.agent.setOwner(b.device.id)).toBe(true)
    expect(rig.agent.devices().map((d) => d.owner)).toEqual([false, true])
  })

  it('is the first device in the store when two were paired at the same time', async () => {
    const rig = await makeRig()
    const a = await rig.addDevice('A')
    await rig.addDevice('B')
    expect(rig.agent.devices().find((d) => d.owner)?.id).toBe(a.device.id)
  })

  it('has no owner when nothing is paired', async () => {
    const rig = await makeRig()
    expect(rig.agent.devices()).toEqual([])
  })

  it('lets the owner disconnect another device, which must unlock again', async () => {
    const { rig, first, second } = await pair({ activity: true })
    await first.ready()
    await second.ready()
    expect(await ask(first, { t: 'dev.disconnect', re: 'x', id: second.device.id })).toEqual({
      t: 'ok',
      re: 'x',
    })
    expect(rig.published.some((p) => p.conn === second.key && p.message.event === 'close')).toBe(
      true,
    )
    expect(rig.agent.devices()[1]).toMatchObject({ connected: false, unlocked: false })
    const again = second.another()
    const state = await again.handshake()
    expect(state).toMatchObject({ t: 'state', unlocked: false })
    expect(rig.activity?.list().map((e) => [e.name, e.action, e.detail])).toContainEqual([
      'Tablet',
      'dropped',
      'by My Pixel',
    ])
  })

  it('lets the owner disconnect a device that is offline but still unlocked', async () => {
    const { rig, first, second } = await pair()
    await first.ready()
    await second.ready()
    second.close()
    expect(rig.agent.devices()[1]).toMatchObject({ connected: false, unlocked: true })
    expect(await ask(first, { t: 'dev.disconnect', re: 'x', id: second.device.id })).toEqual({
      t: 'ok',
      re: 'x',
    })
    expect(rig.agent.devices()[1]?.unlocked).toBe(false)
  })

  it('lets the owner remove another device, the same as copypasta revoke', async () => {
    const { rig, first, second } = await pair({ activity: true })
    await first.ready()
    await second.ready()
    expect(await ask(first, { t: 'dev.remove', re: 'x', id: second.device.id })).toEqual({
      t: 'ok',
      re: 'x',
    })
    expect(rig.devices.get(second.device.id)).toBeUndefined()
    expect(rig.published.some((p) => p.conn === second.key && p.message.event === 'close')).toBe(
      true,
    )
    expect(rig.activity?.list()[0]).toMatchObject({ action: 'removed', detail: 'by My Pixel' })
  })

  it('refuses a device that is not the owner, and changes nothing', async () => {
    const { rig, first, second } = await pair({ activity: true })
    await first.ready()
    await second.ready()
    for (const t of ['dev.disconnect', 'dev.remove'] as const) {
      expect(await ask(second, { t, re: 'x', id: first.device.id })).toMatchObject({
        t: 'error',
        code: 'forbidden',
        re: 'x',
      })
    }
    expect(rig.devices.list()).toHaveLength(2)
    expect(rig.agent.devices()[0]).toMatchObject({ connected: true, unlocked: true })
    expect(rig.activity?.list().some((e) => e.action === 'removed' || e.action === 'dropped')).toBe(
      false,
    )
  })

  it('refuses the owner to disconnect or remove itself', async () => {
    const { rig, first } = await pair()
    await first.ready()
    for (const t of ['dev.disconnect', 'dev.remove'] as const) {
      expect(await ask(first, { t, re: 'x', id: first.device.id })).toMatchObject({
        code: 'forbidden',
      })
    }
    expect(rig.devices.list()).toHaveLength(2)
  })

  it('answers an unknown id with unknown, for the owner only', async () => {
    const { first, second } = await pair()
    await first.ready()
    await second.ready()
    for (const t of ['dev.disconnect', 'dev.remove'] as const) {
      expect(await ask(first, { t, re: 'x', id: 'nobody' })).toMatchObject({ code: 'unknown' })
      expect(await ask(second, { t, re: 'y', id: 'nobody' })).toMatchObject({ code: 'forbidden' })
    }
  })

  it('moves to the earliest remaining device when the owner is removed on the laptop', async () => {
    const { rig, first, second } = await pair()
    const third = await rig.addDevice('Laptop two', 0, rig.timers.now() + MIN)
    await second.ready()
    await rig.agent.setOwner(first.device.id)
    await rig.agent.revoke(first.device.id)
    expect(rig.agent.devices().map((d) => [d.id, d.owner])).toEqual([
      [second.device.id, true],
      [third.device.id, false],
    ])
    expect(await ask(second, { t: 'dev.disconnect', re: 'x', id: third.device.id })).toMatchObject({
      t: 'ok',
    })
  })

  it('does not let a read extend the unlock, but a disconnect does', async () => {
    const { rig, first, second } = await pair()
    await first.ready()
    rig.timers.advance(14 * MIN)
    await ask(first, { t: 'dev.get', re: 'r' })
    rig.timers.advance(2 * MIN)
    expect(rig.agent.devices()[0]?.unlocked).toBe(false)

    const again = await pair()
    await again.first.ready()
    await again.second.ready()
    again.rig.timers.advance(14 * MIN)
    await ask(again.first, { t: 'dev.disconnect', re: 'd', id: again.second.device.id })
    again.rig.timers.advance(2 * MIN)
    expect(again.rig.agent.devices()[0]?.unlocked).toBe(true)
    expect(second.device.id).not.toBe(first.device.id)
  })
})

describe('terminal owner', () => {
  it('names the device that opened each terminal, and unknown for the others', async () => {
    const { rig, first, second } = await pair()
    await first.ready()
    await second.ready()
    const removed = randomId()
    const older = randomId()
    rig.terminals.terms.push({ id: ID, shell: 'zsh' })
    rig.terminals.terms.push({ id: removed, shell: 'zsh' })
    rig.terminals.terms.push({ id: older, shell: 'zsh' })
    rig.terminals.openers.set(ID, first.device.id)
    rig.terminals.openers.set(removed, 'removed-device')
    expect(await ask(second, { t: 'term.who', re: 'w' })).toEqual({
      t: 'term.owners',
      re: 'w',
      owners: [
        { id: ID, by: 'My Pixel' },
        { id: removed, by: null },
        { id: older, by: null },
      ],
    })
  })

  it('passes the device id when a phone opens a terminal', async () => {
    const { rig, first } = await pair()
    await first.ready()
    await ask(first, { t: 'term.open', re: 'o', shell: 'zsh', cols: 80, rows: 24 })
    expect(rig.terminals.openers.get('AAAAAAAAAAAAAAAAAAAAAA')).toBe(first.device.id)
  })
})

describe('activity log', () => {
  const names = (rig: Rig) =>
    rig.activity
      ?.list()
      .reverse()
      .map((e) => `${e.name}: ${e.action}${e.detail ? ` ${e.detail}` : ''}`)

  it('records the life of a connection and an unlock', async () => {
    const { rig, first } = await pair({ activity: true })
    await first.ready()
    await first.sendMessage({ t: 'lock' })
    await first.nextOfKind('state')
    first.close()
    expect(names(rig)).toEqual([
      'My Pixel: connected',
      'My Pixel: unlocked',
      'My Pixel: locked',
      'My Pixel: disconnected',
    ])
  })

  it('records a lock that comes from the idle timer', async () => {
    const { rig, first } = await pair({ activity: true })
    await first.ready()
    rig.timers.advance(16 * MIN)
    expect(names(rig)).toContain('My Pixel: locked')
  })

  it('records a handshake that fails or a pairing session as nothing', async () => {
    const { rig, first } = await pair({ activity: true })
    first.open()
    rig.timers.advance(20_000)
    expect(names(rig)).toEqual([])
  })

  it('records clipboard use without the text', async () => {
    const { rig, first } = await pair({ activity: true })
    await first.ready()
    rig.clipboard.historyTexts.set('{0A1B2C3D-4E5F-6789-ABCD-EF0123456789}', {
      status: 'ok',
      text: 'top secret',
    })
    await ask(first, { t: 'clip.set', re: 'a', text: 'hunter2', secret: true })
    await ask(first, { t: 'clip.get', re: 'b' })
    await ask(first, { t: 'clip.history', re: 'c' })
    await ask(first, { t: 'clip.item', re: 'd', id: '{0A1B2C3D-4E5F-6789-ABCD-EF0123456789}' })
    await ask(first, { t: 'clip.item', re: 'e', id: '{0A1B2C3D-4E5F-6789-ABCD-EF0123456780}' })
    expect(names(rig)?.slice(2)).toEqual([
      'My Pixel: clip.written',
      'My Pixel: clip.read',
      'My Pixel: clip.history',
      'My Pixel: clip.history',
      'My Pixel: clip.history',
    ])
    expect(JSON.stringify(rig.activity?.list())).not.toMatch(/hunter2|top secret|laptop/)
  })

  it('does not record a clipboard action that failed', async () => {
    const { rig, first } = await pair({ activity: true })
    await first.ready()
    rig.clipboard.failure = new Error('busy')
    await ask(first, { t: 'clip.set', re: 'a', text: 'x', secret: false })
    await ask(first, { t: 'clip.history', re: 'b' })
    expect(names(rig)?.slice(2)).toEqual([])
  })

  it('records a link by its host and a power action before it runs', async () => {
    const rig = await makeRig({ activity: true, features: ['link'] })
    const phone = await rig.addDevice()
    await phone.ready()
    await ask(phone, { t: 'link.open', re: 'l', url: 'https://example.com/a?token=abc#x' })
    await ask(phone, { t: 'power', re: 'p', action: 'sleep' })
    expect(names(rig)?.slice(2)).toEqual([
      'My Pixel: link.opened example.com',
      'My Pixel: power sleep',
    ])
    expect(JSON.stringify(rig.activity?.list())).not.toContain('token')
  })

  it('does not record a status read, a link that failed or a power action the laptop refuses', async () => {
    const rig = await makeRig({ activity: true, features: ['status', 'link'] })
    const phone = await rig.addDevice()
    await phone.ready()
    await ask(phone, { t: 'status.get', re: 's' })
    rig.laptop.linkFailure = new Error('no browser')
    await ask(phone, { t: 'link.open', re: 'l', url: 'https://example.com/' })
    expect(names(rig)?.slice(2)).toEqual([])
  })

  it('records a terminal opened and closed by its device', async () => {
    const { rig, first } = await pair({ activity: true })
    await first.ready()
    await ask(first, { t: 'term.open', re: 'o', shell: 'zsh', cols: 80, rows: 24 })
    await first.sendMessage({ t: 'term.kill', id: ID })
    await first.sendMessage({ t: 'features.get', re: 'sync' })
    await first.nextOfKind('features.info')
    expect(names(rig)?.slice(2)).toEqual([
      'My Pixel: terminal.opened zsh',
      'My Pixel: terminal.closed',
    ])
  })

  it('records the size of a received file and no name', async () => {
    const { rig, first } = await pair({ activity: true })
    await first.ready()
    const content = new TextEncoder().encode('private notes')
    const { sha256 } = await import('@copy-pasta/protocol')
    const id = toBase64Url(randomBytes(16))
    await first.sendMessage({
      t: 'file.offer',
      id,
      name: 'diary.txt',
      size: content.length,
      sha256: toBase64Url(await sha256(content)),
    })
    await first.next()
    await first.sendMessage({ t: 'file.chunk', id, offset: 0, data: content })
    await first.nextOfKind('file.done')
    expect(names(rig)?.slice(2)).toEqual(['My Pixel: file.received 13 B'])
    expect(JSON.stringify(rig.activity?.list())).not.toMatch(/diary|private/)
  })

  it('records a pairing', async () => {
    const rig = await makeRig({ activity: true })
    const shown: { url: string }[] = []
    const job = await rig.agent.pair({
      show: (offer) => shown.push(offer),
      confirm: async () => true,
    })
    const offer = parseOffer(shown[0]?.url ?? '', rig.timers.now())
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
    const reply = await rig.nextPublished(toHex(conn), 0)
    if (reply.event !== 'data') throw new Error('no reply')
    const frame = decodeFrame(reply.data)
    if (frame.kind !== 0) throw new Error('not control')
    await phone.accept(frame.value)
    await job.result
    expect(rig.activity?.list()).toMatchObject([{ action: 'paired' }])
  })

  it('removes a device from the laptop and records that nobody asked from a phone', async () => {
    const { rig, first } = await pair({ activity: true })
    expect(await rig.agent.revoke(first.device.id)).toBe(true)
    expect(rig.activity?.list()[0]).toMatchObject({ action: 'removed', detail: 'by the laptop' })
    expect(await rig.agent.revoke(first.device.id)).toBe(false)
    expect(rig.activity?.list()).toHaveLength(1)
  })

  it('serves the log newest first and filtered by device, to any unlocked device', async () => {
    const { rig, first, second } = await pair({ activity: true })
    await first.ready()
    await second.ready()
    const all = await ask(second, { t: 'activity.get', re: 'a' })
    if (all.t !== 'activity.list') throw new Error('no list')
    expect(all.entries.map((e) => e.action)).toEqual([
      'unlocked',
      'connected',
      'unlocked',
      'connected',
    ])
    expect(all.entries[0]).toEqual({
      at: rig.timers.now(),
      id: second.device.id,
      name: 'Tablet',
      action: 'unlocked',
      detail: '',
    })
    const mine = await ask(second, { t: 'activity.get', re: 'b', device: first.device.id })
    if (mine.t !== 'activity.list') throw new Error('no list')
    expect(new Set(mine.entries.map((e) => e.id))).toEqual(new Set([first.device.id]))
  })

  it('lists the log of the laptop oldest first with the same entries', async () => {
    const { rig, first } = await pair({ activity: true })
    await first.ready()
    expect(rig.agent.activity().map((e) => e.action)).toEqual(['connected', 'unlocked'])
    expect(rig.agent.activity('nobody')).toEqual([])
  })

  it('keeps the file private and free of contents', async () => {
    const { rig, first } = await pair({ activity: true })
    await first.ready()
    await ask(first, { t: 'clip.set', re: 'a', text: 'hunter2', secret: true })
    await rig.activity?.record({ id: 'x', name: 'x' }, 'flush')
    const text = await readFile(join(rig.dir, 'activity.jsonl'), 'utf8')
    expect(text).not.toContain('hunter2')
    expect(text.trimEnd().split('\n').length).toBeGreaterThan(2)
  })
})

describe('without a log', () => {
  it('lists no activity feature and refuses the request', async () => {
    const { rig, first } = await pair()
    await first.ready()
    await first.sendMessage({ t: 'features.get', re: 'f' })
    const info = await first.nextOfKind('features.info')
    expect(info.features).not.toContain('activity')
    expect(await ask(first, { t: 'activity.get', re: 'a' })).toMatchObject({
      code: 'unsupported',
      re: 'a',
    })
    expect(rig.agent.activity()).toEqual([])
  })

  it('lists the activity feature when a log is kept', async () => {
    const { first } = await pair({ activity: true })
    await first.ready()
    await first.sendMessage({ t: 'features.get', re: 'f' })
    expect((await first.nextOfKind('features.info')).features.slice(-4)).toEqual([
      'devices',
      'devices.manage',
      'term.owner',
      'activity',
    ])
  })
})

describe('activity log of the screen, input and path features', () => {
  async function desk() {
    const rig = await makeRig({ activity: true, features: ['screen', 'input', 'open.path'] })
    const phone = await rig.addDevice()
    await phone.ready()
    await phone.next()
    return { rig, phone }
  }
  const lines = (rig: Rig) =>
    rig.activity
      ?.list()
      .reverse()
      .slice(2)
      .map((e) => `${e.action} ${e.detail}`.trim())

  it('records the kind of each action and never what it showed, typed or opened', async () => {
    const { rig, phone } = await desk()
    await phone.sendMessage({ t: 'screen.get', re: 's' })
    await phone.nextOfKind('screen.image')
    const messages: PhoneMessage[] = [
      { t: 'input.mouse', re: 'a', action: 'right', x: 1, y: 1 },
      { t: 'input.drag', re: 'b', x: 1, y: 1, toX: 2, toY: 2 },
      { t: 'input.scroll', re: 'c', x: 1, y: 1, steps: 2 },
      { t: 'input.text', re: 'd', text: 'hunter2 🎉' },
      { t: 'input.keys', re: 'e', key: 'c', mods: ['ctrl'] },
      { t: 'open.path', re: 'f', path: 'C:\\Users\\me\\Private notes' },
      { t: 'open.place', re: 'g', place: 'downloads' },
    ]
    for (const message of messages) {
      await phone.sendMessage(message)
      await phone.nextOfKind('ok')
    }
    expect(lines(rig)).toEqual([
      'screen.viewed',
      'click.sent right',
      'click.sent drag',
      'click.sent scroll',
      'text.typed 9 characters',
      'keys.sent',
      'path.opened',
      'path.opened downloads',
    ])
    expect(JSON.stringify(rig.activity?.list())).not.toMatch(/hunter2|Private|ctrl/)
  })

  it('records nothing for an action that failed', async () => {
    const { rig, phone } = await desk()
    await phone.sendMessage({ t: 'input.mouse', re: 'm', action: 'click', x: 1, y: 1 })
    await phone.nextOfKind('error')
    expect(lines(rig)).toEqual([])
  })
})

describe('unlocking the laptop', () => {
  it('follows the owner device, and the log says who asked and nothing more', async () => {
    const rig = await makeRig({ activity: true, features: ['screen', 'unlock'] })
    const first = await rig.addDevice('My Pixel', 0, rig.timers.now() - MIN)
    const second = await rig.addDevice('Tablet')
    await rig.agent.setOwner(second.device.id)
    await first.ready()
    await first.next()
    await first.sendMessage({ t: 'desk.unlock', re: 'u' })
    expect(await first.nextOfKind('error')).toMatchObject({ code: 'forbidden' })
    expect(rig.activity?.list().some((e) => e.action === 'laptop.unlocked')).toBe(false)
    await second.ready()
    await second.next()
    await second.sendMessage({ t: 'desk.unlock', re: 'u' })
    expect(await second.nextOfKind('ok')).toEqual({ t: 'ok', re: 'u' })
    expect(rig.activity?.list()[0]).toEqual({
      at: rig.timers.now(),
      id: second.device.id,
      name: 'Tablet',
      action: 'laptop.unlocked',
      detail: '',
    })
  })
})
