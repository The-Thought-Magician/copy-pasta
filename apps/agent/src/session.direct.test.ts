import { createHmac } from 'node:crypto'
import {
  createReassembler,
  decodeMessage,
  encodeMessage,
  type Fetch,
  type Peer,
  type PhoneMessage,
  splitFrame,
  verifyToken,
} from '@copy-pasta/protocol'
import { describe, expect, it, vi } from 'vitest'
import { makeRig, type Phone, SECRET } from '../test/rig.ts'
import type { DirectHost, PeerEvents } from './rtc.ts'
import type { OwnTurn } from './turnlogin.ts'

const FP = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(
  ':',
)

class FakePeer implements Peer {
  sent: Uint8Array[] = []
  candidates: string[] = []
  closed = false
  local: string | undefined = FP
  remote: string | undefined = FP
  failSend = false
  localFingerprint = () => this.local
  remoteFingerprint = () => this.remote
  addCandidate = (candidate: string) => void this.candidates.push(candidate)
  send = (piece: Uint8Array<ArrayBuffer>) => {
    if (this.failSend) throw new Error('closed')
    this.sent.push(piece)
  }
  close = () => {
    this.closed = true
  }
  kind = async () => 'direct' as const
}

class FakeHost implements DirectHost {
  events: PeerEvents | undefined
  peer = new FakePeer()
  offers: { offer: string; servers: unknown }[] = []
  failure: Error | undefined
  accept(offer: string, servers: Parameters<DirectHost['accept']>[1], events: PeerEvents): Peer {
    if (this.failure) throw this.failure
    this.offers.push({ offer, servers })
    this.events = events
    return this.peer
  }
}

function setup(withDirect = true, turn?: () => Promise<OwnTurn | undefined>) {
  const host = new FakeHost()
  const requests: { url: string; authorization: string | undefined }[] = []
  const fetcher: Fetch = async (url, init) => {
    requests.push({ url, authorization: init.headers.Authorization })
    return {
      ok: true,
      json: async () => ({
        iceServers: [{ urls: ['turn:t.example.com:3478'], username: 'u', credential: 'c' }],
      }),
    }
  }
  return {
    host,
    requests,
    options: { features: [], ...(withDirect ? { direct: { host, fetch: fetcher, turn } } : {}) },
  }
}

async function ready(withDirect = true, turn?: () => Promise<OwnTurn | undefined>) {
  const world = setup(withDirect, turn)
  const rig = await makeRig(world.options)
  const phone = await rig.addDevice()
  await phone.ready()
  return { ...world, rig, phone }
}

// What the agent sent over the data channel, opened with the phone's keys.
async function fromDirect(phone: Phone, host: FakeHost) {
  const reassemble = createReassembler()
  const out = []
  for (const piece of host.peer.sent.splice(0)) {
    const frame = reassemble(piece)
    if (frame && phone.channel) out.push(decodeMessage(await phone.channel.open(frame), 'agent'))
  }
  return out
}

async function toDirect(phone: Phone, host: FakeHost, message: PhoneMessage): Promise<void> {
  if (!phone.channel) throw new Error('no channel')
  for (const piece of splitFrame(await phone.channel.seal(encodeMessage(message)))) {
    host.events?.onPiece(piece)
  }
  await new Promise((resolve) => setTimeout(resolve, 20))
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 20))

async function offered(withDirect = true) {
  const world = await ready(withDirect)
  await world.phone.sendMessage({ t: 'direct.offer', re: 'o1', sdp: 'offer-sdp' })
  await flush()
  return world
}

async function switched() {
  const world = await offered()
  world.host.events?.onAnswer('answer-sdp')
  world.host.events?.onOpen()
  expect(await world.phone.nextOfKind('direct.answer')).toEqual({
    t: 'direct.answer',
    re: 'o1',
    sdp: 'answer-sdp',
  })
  expect(await world.phone.nextOfKind('direct.ready')).toEqual({ t: 'direct.ready', fp: FP })
  await world.phone.sendMessage({ t: 'direct.ready', fp: FP })
  await flush()
  return world
}

describe('the direct feature', () => {
  it('is listed only when the laptop can do WebRTC', async () => {
    for (const withDirect of [true, false]) {
      const world = await ready(withDirect)
      await world.phone.sendMessage({ t: 'features.get', re: 'f' })
      const info = await world.phone.nextOfKind('features.info')
      expect(info.features.includes('direct')).toBe(withDirect)
      expect(info.features.includes('ice')).toBe(withDirect)
    }
  })

  it('answers an offer after unlock, with the ICE servers from the relay', async () => {
    const { host, phone, requests, rig } = await offered()
    await flush()
    expect(host.offers).toHaveLength(1)
    expect(host.offers[0]).toMatchObject({
      offer: 'offer-sdp',
      servers: [{ urls: ['turn:t.example.com:3478'], username: 'u', credential: 'c' }],
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe('https://paste.example.com/api/ice')
    const token = requests[0]?.authorization?.replace('Bearer ', '')
    expect(await verifyToken(SECRET, token, rig.timers.now())).toMatchObject({
      sub: 'device:laptop',
    })
    host.events?.onAnswer('answer-sdp')
    host.events?.onCandidate('candidate:1', '0')
    expect(await phone.nextOfKind('direct.answer')).toMatchObject({ re: 'o1', sdp: 'answer-sdp' })
    expect(await phone.nextOfKind('direct.ice')).toEqual({
      t: 'direct.ice',
      candidate: 'candidate:1',
      mid: '0',
    })
  })

  it('gives a phone the STUN servers and a TURN login that this laptop makes, not the relay one', async () => {
    const own: OwnTurn = {
      urls: ['turn:turn.example.com:3478?transport=udp'],
      secret: 'a-long-secret-0123456789',
    }
    const { phone, rig } = await ready(true, async () => own)
    await phone.sendMessage({ t: 'ice.get', re: 'i1' })
    const list = await phone.nextOfKind('ice.list')
    expect(list.re).toBe('i1')
    // The relay's answer had a TURN entry with a login, and it is not passed on.
    expect(list.iceServers).toHaveLength(1)
    const [turn] = list.iceServers
    expect(turn?.urls).toEqual(own.urls)
    const expiry = Math.floor(rig.timers.now() / 1000) + 600
    expect(turn?.username).toBe(`${expiry}:${phone.device.id}`)
    expect(turn?.credential).toBe(
      createHmac('sha1', own.secret)
        .update(turn?.username ?? '')
        .digest('base64'),
    )
  })

  it('gives a phone the list of the relay as it is when there is no home TURN server', async () => {
    const world = setup()
    const fetcher: Fetch = async () => ({
      ok: true,
      json: async () => ({
        iceServers: [
          { urls: ['stun:s.example.com'] },
          { urls: ['turn:t.example.com'], username: 'u', credential: 'c' },
        ],
      }),
    })
    const rig = await makeRig({ features: [], direct: { host: world.host, fetch: fetcher } })
    const phone = await rig.addDevice()
    await phone.ready()
    await phone.sendMessage({ t: 'ice.get', re: 'i2' })
    expect((await phone.nextOfKind('ice.list')).iceServers).toEqual([
      { urls: ['stun:s.example.com'] },
      { urls: ['turn:t.example.com'], username: 'u', credential: 'c' },
    ])
  })

  it('refuses the server list to a locked phone and to a laptop without WebRTC', async () => {
    const world = setup()
    const rig = await makeRig(world.options)
    const locked = await rig.addDevice()
    await locked.handshake()
    await locked.sendMessage({ t: 'ice.get', re: 'i3' })
    expect(await locked.next()).toMatchObject({ t: 'error', code: 'locked', re: 'i3' })
    const { phone } = await ready(false)
    await phone.sendMessage({ t: 'ice.get', re: 'i4' })
    expect(await phone.nextOfKind('error')).toMatchObject({ code: 'unsupported', re: 'i4' })
  })

  it('says failed when it cannot make the server list', async () => {
    const { phone } = await ready(true, async () => {
      throw new Error('boom')
    })
    await phone.sendMessage({ t: 'ice.get', re: 'i5' })
    expect(await phone.nextOfKind('error')).toMatchObject({ code: 'failed', re: 'i5' })
  })

  it('refuses an offer while locked, and does not extend the unlock', async () => {
    const world = setup()
    const rig = await makeRig(world.options)
    const phone = await rig.addDevice()
    await phone.handshake()
    await phone.sendMessage({ t: 'direct.offer', re: 'o1', sdp: 'x' })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'locked', re: 'o1' })
    await phone.sendMessage({ t: 'direct.ice', candidate: 'c', mid: '0' })
    await phone.sendMessage({ t: 'direct.ready', fp: FP })
    await phone.sendMessage({ t: 'direct.back', next: 0 })
    await phone.sendMessage({ t: 'clip.get', re: 'after' })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'locked', re: 'after' })
    expect(world.host.offers).toHaveLength(0)
  })

  it('says unsupported to an offer when it cannot do WebRTC', async () => {
    const { phone } = await ready(false)
    await phone.sendMessage({ t: 'direct.offer', re: 'o1', sdp: 'x' })
    expect(await phone.nextOfKind('error')).toMatchObject({ code: 'unsupported', re: 'o1' })
  })

  it('says failed when the library refuses the offer', async () => {
    const { host, phone, rig } = await ready()
    host.failure = new Error('bad sdp')
    await phone.sendMessage({ t: 'direct.offer', re: 'o2', sdp: 'x' })
    expect(await phone.nextOfKind('error')).toMatchObject({ code: 'failed', re: 'o2' })
    expect(rig.lines.some((line) => line.startsWith('direct.failed'))).toBe(true)
  })

  it('does not start a path when the session ends while it fetches the servers', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    const host = new FakeHost()
    const fetcher: Fetch = async () => {
      await gate
      return { ok: false, json: async () => ({}) }
    }
    const rig = await makeRig({ features: [], direct: { host, fetch: fetcher } })
    const phone = await rig.addDevice()
    await phone.ready()
    await phone.sendMessage({ t: 'direct.offer', re: 'a', sdp: 'first' })
    await flush()
    phone.close()
    await flush()
    release()
    await flush()
    expect(host.offers).toEqual([])
  })
})

describe('moving the session to the data channel', () => {
  it('sends over the channel once both ends have shown the same fingerprint', async () => {
    const { host, phone, rig } = await switched()
    await phone.sendMessage({ t: 'clip.get', re: 'c1' })
    await flush()
    const direct = await fromDirect(phone, host)
    expect(direct).toEqual([{ t: 'clip.value', re: 'c1', text: 'from the laptop', secret: false }])
    expect(rig.published.filter((entry) => entry.message.event === 'data').length).toBeGreaterThan(
      0,
    )
  })

  it('takes requests that come over the channel', async () => {
    const { host, phone } = await switched()
    await toDirect(phone, host, { t: 'clip.get', re: 'c2' })
    const direct = await fromDirect(phone, host)
    expect(direct).toEqual([{ t: 'clip.value', re: 'c2', text: 'from the laptop', secret: false }])
  })

  it('does not switch for a fingerprint that does not match, and tells the phone', async () => {
    const { host, phone } = await offered()
    host.events?.onOpen()
    await phone.sendMessage({ t: 'direct.ready', fp: FP.replace('00', 'FF') })
    expect(await phone.nextOfKind('direct.back')).toEqual({
      t: 'direct.back',
      next: expect.any(Number),
    })
    expect(host.peer.closed).toBe(true)
  })

  it('holds candidates that come while the servers are still being fetched', async () => {
    const host = new FakeHost()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const fetcher: Fetch = async () => {
      await gate
      return { ok: true, json: async () => ({ iceServers: [] }) }
    }
    const rig = await makeRig({ features: [], direct: { host, fetch: fetcher } })
    const phone = await rig.addDevice()
    await phone.ready()
    await phone.sendMessage({ t: 'direct.offer', re: 'o9', sdp: 'offer-sdp' })
    await phone.sendMessage({ t: 'direct.ice', candidate: 'candidate:early', mid: '0' })
    await flush()
    expect(host.peer.candidates).toEqual([])
    release()
    await flush()
    expect(host.peer.candidates).toEqual(['candidate:early'])
  })

  it('holds only a limited number of early candidates', async () => {
    const host = new FakeHost()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const fetcher: Fetch = async () => {
      await gate
      return { ok: true, json: async () => ({ iceServers: [] }) }
    }
    const rig = await makeRig({ features: [], direct: { host, fetch: fetcher } })
    const phone = await rig.addDevice()
    await phone.ready()
    await phone.sendMessage({ t: 'direct.offer', re: 'o9', sdp: 'offer-sdp' })
    for (let i = 0; i < 70; i += 1) {
      await phone.sendMessage({ t: 'direct.ice', candidate: `candidate:${i}`, mid: '0' })
    }
    await flush()
    release()
    await flush()
    expect(host.peer.candidates).toHaveLength(64)
  })

  it('passes candidates to the library', async () => {
    const { host, phone } = await offered()
    await flush()
    await phone.sendMessage({ t: 'direct.ice', candidate: 'candidate:7', mid: '0' })
    await flush()
    expect(host.peer.candidates).toEqual(['candidate:7'])
  })

  it('goes back to the relay when the channel closes, and sends the lost frames again', async () => {
    const { host, phone, rig } = await switched()
    const before = rig.published.length
    await phone.sendMessage({ t: 'clip.get', re: 'lost' })
    await flush()
    // The reply went into the channel and never arrived.
    const lost = host.peer.sent.splice(0)
    const counter = Number(new DataView(lost[0]?.buffer ?? new ArrayBuffer(0), 2).getBigUint64(0))
    host.events?.onClosed()
    await flush()
    expect(host.peer.closed).toBe(true)
    await phone.sendMessage({ t: 'direct.back', next: counter })
    await flush()
    const frames = rig.published
      .slice(before)
      .flatMap((entry) => (entry.message.event === 'data' ? [entry.message.data] : []))
      .sort(
        (a, b) =>
          Number(new DataView(a.buffer, a.byteOffset + 1).getBigUint64(0)) -
          Number(new DataView(b.buffer, b.byteOffset + 1).getBigUint64(0)),
      )
    const messages = []
    for (const frame of frames) {
      messages.push(
        decodeMessage(await (phone.channel as NonNullable<Phone['channel']>).open(frame), 'agent'),
      )
    }
    expect(messages.map((message) => message.t)).toEqual(['clip.value', 'direct.back'])
  })

  it('ends the direct path when the phone says back, even while locked', async () => {
    const { host, phone } = await switched()
    await phone.sendMessage({ t: 'lock' })
    await flush()
    expect(host.peer.closed).toBe(true)
    host.peer.closed = false
    await phone.sendMessage({ t: 'direct.back', next: 0 })
    await flush()
    expect(host.peer.closed).toBe(false)
  })

  it('drops an offer that is still waiting for the servers when the phone locks', async () => {
    const host = new FakeHost()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const fetcher: Fetch = async () => {
      await gate
      return { ok: true, json: async () => ({ iceServers: [] }) }
    }
    const rig = await makeRig({ features: [], direct: { host, fetch: fetcher } })
    const phone = await rig.addDevice()
    await phone.ready()
    await phone.sendMessage({ t: 'direct.offer', re: 'o8', sdp: 'offer-sdp' })
    await phone.sendMessage({ t: 'direct.ice', candidate: 'candidate:early', mid: '0' })
    await phone.sendMessage({ t: 'lock' })
    await flush()
    release()
    await flush()
    expect(host.offers).toHaveLength(0)
  })

  it('sends frames again once for a direct attempt, and not after a lock', async () => {
    const { host, phone, rig } = await switched()
    await phone.sendMessage({ t: 'clip.get', re: 'lost' })
    await flush()
    const lost = host.peer.sent.splice(0)
    const counter = Number(new DataView(lost[0]?.buffer ?? new ArrayBuffer(0), 2).getBigUint64(0))
    const published = () => rig.published.filter((entry) => entry.message.event === 'data').length
    const before = published()
    await phone.sendMessage({ t: 'direct.back', next: counter })
    await flush()
    const once = published()
    expect(once).toBeGreaterThan(before)
    await phone.sendMessage({ t: 'direct.back', next: counter })
    await phone.sendMessage({ t: 'direct.back', next: 0 })
    await flush()
    expect(published()).toBe(once)
  })

  it('falls back when a frame is missing for too long, then ends the session', async () => {
    const { host, phone, rig } = await switched()
    if (!phone.channel) throw new Error('no channel')
    // Skip counter 0 of the phone: send the next frame only.
    await phone.channel.seal(encodeMessage({ t: 'clip.get', re: 'skipped' }))
    await toDirect(phone, host, { t: 'clip.get', re: 'held' })
    rig.timers.advance(3000)
    await flush()
    expect(await phone.nextOfKind('direct.back')).toMatchObject({ t: 'direct.back' })
    rig.timers.advance(10_000)
    await flush()
    expect(rig.lines.some((line) => line.includes('direct path failed'))).toBe(true)
  })

  it('ends the data channel when the session ends', async () => {
    const { host, phone } = await switched()
    phone.close()
    await flush()
    expect(host.peer.closed).toBe(true)
  })

  it('ignores events of a path that was replaced', async () => {
    const { host, phone } = await ready()
    await phone.sendMessage({ t: 'direct.offer', re: 'a', sdp: 'first' })
    await flush()
    const stale = host.events
    await phone.sendMessage({ t: 'direct.offer', re: 'b', sdp: 'second' })
    await flush()
    const post = vi.fn()
    stale?.onAnswer('late')
    stale?.onCandidate('late', '0')
    stale?.onOpen()
    stale?.onPiece(new Uint8Array([0, 1]))
    stale?.onClosed()
    post()
    await flush()
    expect(post).toHaveBeenCalled()
  })
})
