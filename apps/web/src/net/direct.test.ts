import { type AgentMessage, createPaths, type IceServer, type Paths } from '@copy-pasta/protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { FakeScheduler } from '../../test/scheduler.ts'
import { until } from '../../test/until.ts'
import {
  browserDirectDeps,
  OPEN_MS,
  pathsHolder,
  RETRY_MS,
  START_MS,
  startDirect,
} from './direct.ts'
import { getPath, setPath } from './path.ts'
import type { PeerEvents, PhonePeer } from './rtc.ts'

const FP = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(
  ':',
)

type Fake = PhonePeer & {
  sent: Uint8Array[]
  candidates: string[]
  closed: boolean
  offered: number
  answers: string[]
  offerFails: boolean
  events: PeerEvents
}

function fakePeer(events: PeerEvents): Fake {
  const peer: Fake = {
    sent: [],
    candidates: [],
    closed: false,
    offered: 0,
    answers: [],
    offerFails: false,
    events,
    offer: async () => {
      peer.offered += 1
      return 'offer-sdp'
    },
    setAnswer: async (sdp) => void peer.answers.push(sdp),
    localFingerprint: () => FP,
    remoteFingerprint: () => FP,
    addCandidate: (candidate) => void peer.candidates.push(candidate),
    send: (piece) => void peer.sent.push(piece),
    close: () => {
      peer.closed = true
    },
    kind: async () => 'turn',
  }
  return peer
}

function setup(options: { webrtc?: boolean; withPaths?: boolean; ice?: boolean } = {}) {
  const conn = new FakeConnection()
  conn.set({ status: 'connected', features: options.ice ? ['direct', 'ice'] : ['direct'] })
  const scheduler = new FakeScheduler()
  const relayed: Uint8Array[] = []
  const delivered: Uint8Array[] = []
  const paths: Paths = createPaths({
    relay: (bytes) => void relayed.push(bytes),
    deliver: (bytes) => void delivered.push(bytes),
    schedule: scheduler.schedule,
    failed: () => undefined,
  })
  const peers: Fake[] = []
  const createPeer = vi.fn((_servers: IceServer[], events: PeerEvents) => {
    if (options.webrtc === false) return undefined
    const peer = fakePeer(events)
    peers.push(peer)
    return peer
  })
  const servers = vi.fn(async () => [{ urls: ['stun:s.example.com'] }])
  const direct = startDirect({
    conn,
    paths: () => (options.withPaths === false ? undefined : paths),
    servers,
    createPeer,
    schedule: scheduler.schedule,
  })
  return { conn, scheduler, paths, relayed, delivered, peers, createPeer, servers, direct }
}

type World = ReturnType<typeof setup>

async function begun(w: World) {
  w.scheduler.fireMs(START_MS)
  await until(() => w.conn.waiting.length === 1)
}

async function answered(w: World) {
  await begun(w)
  w.conn.last.resolve({ t: 'direct.answer', re: 'r1', sdp: 'answer-sdp' })
  await until(() => (w.peers[0]?.answers.length ?? 0) === 1)
}

async function switched(w: World) {
  await answered(w)
  const peer = w.peers[0] as Fake
  peer.events.onOpen()
  w.conn.emit({ t: 'direct.ready', fp: FP })
  await until(() => getPath() === 'turn')
  return peer
}

afterEach(() => setPath('relay'))

describe('when it starts', () => {
  it('waits a moment after unlock and only when the laptop lists the feature', () => {
    const w = setup()
    expect(w.scheduler.pending.map((job) => job.ms)).toEqual([START_MS])
    const none = setup()
    none.scheduler.fire()
    none.conn.set({ status: 'locked' })
    expect(none.scheduler.pending).toEqual([])
    for (const change of [
      { features: undefined },
      { features: ['status'] },
      { status: 'locked' },
    ] as const) {
      const quiet = new FakeConnection()
      quiet.set({ status: 'connected', features: ['direct'], ...change })
      const scheduler = new FakeScheduler()
      startDirect({
        conn: quiet,
        paths: () => undefined,
        servers: async () => [],
        createPeer: () => undefined,
        schedule: scheduler.schedule,
      })
      expect(scheduler.pending).toEqual([])
    }
  })

  it('does nothing without frame paths or without WebRTC', async () => {
    const noPaths = setup({ withPaths: false })
    noPaths.scheduler.fireMs(START_MS)
    await Promise.resolve()
    expect(noPaths.servers).not.toHaveBeenCalled()

    const noRtc = setup({ webrtc: false })
    noRtc.scheduler.fireMs(START_MS)
    await until(() => noRtc.createPeer.mock.calls.length === 1)
    expect(noRtc.conn.waiting).toHaveLength(0)
  })

  it('sends an offer and uses the answer', async () => {
    const w = setup()
    await answered(w)
    expect(w.conn.waiting[0]?.message).toEqual({ t: 'direct.offer', re: 'r1', sdp: 'offer-sdp' })
    expect(w.peers).toHaveLength(1)
    expect(w.createPeer.mock.calls[0]?.[0]).toEqual([{ urls: ['stun:s.example.com'] }])
  })

  it('asks the laptop for the servers when it can give them, and leaves out the ones on a private network', async () => {
    const w = setup({ ice: true })
    w.scheduler.fireMs(START_MS)
    await until(() => w.conn.waiting.length === 1)
    expect(w.conn.last.message).toMatchObject({ t: 'ice.get' })
    expect(w.servers).not.toHaveBeenCalled()
    w.conn.last.resolve({
      t: 'ice.list',
      re: 'r1',
      iceServers: [
        { urls: ['turn:turn.example.com:3478'], username: '1:d', credential: 'c' },
        { urls: ['turn:192.168.1.9:3478'], username: '1:d', credential: 'c' },
      ],
    })
    await until(() => w.conn.waiting.length === 2)
    expect(w.conn.waiting[1]?.message).toMatchObject({ t: 'direct.offer' })
    expect(w.createPeer.mock.calls[0]?.[0]).toEqual([
      { urls: ['turn:turn.example.com:3478'], username: '1:d', credential: 'c' },
    ])
  })

  it('uses the relay list when the laptop does not answer with servers, or does not answer', async () => {
    for (const fail of ['error', 'reject'] as const) {
      const w = setup({ ice: true })
      w.scheduler.fireMs(START_MS)
      await until(() => w.conn.waiting.length === 1)
      if (fail === 'error')
        w.conn.last.resolve({ t: 'error', code: 'failed', message: 'x', re: 'r1' })
      else w.conn.last.reject(new Error('closed'))
      await until(() => w.createPeer.mock.calls.length === 1)
      expect(w.servers).toHaveBeenCalledTimes(1)
      expect(w.createPeer.mock.calls[0]?.[0]).toEqual([{ urls: ['stun:s.example.com'] }])
    }
  })

  it('ignores an answer that is not one', async () => {
    const w = setup()
    await begun(w)
    w.conn.last.resolve({ t: 'ok', re: 'r1' } as AgentMessage)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(w.peers[0]?.answers).toEqual([])
  })

  it('starts over when the offer is refused', async () => {
    const w = setup()
    await begun(w)
    w.conn.last.reject(new Error('unsupported'))
    await until(() => w.conn.sent.some((message) => message.t === 'direct.back'))
    expect(w.peers[0]?.closed).toBe(true)
    expect(w.scheduler.pending.map((job) => job.ms)).toContain(RETRY_MS)
  })

  it('does not set a path up for a session that ended while it fetched the servers', async () => {
    const w = setup()
    let release: (value: IceServer[]) => void = () => undefined
    w.servers.mockReturnValueOnce(new Promise((resolve) => (release = resolve)))
    w.scheduler.fireMs(START_MS)
    w.conn.set({ status: 'connecting' })
    release([])
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(w.createPeer).not.toHaveBeenCalled()
  })

  it('does not use an answer that came after the session ended', async () => {
    const w = setup()
    await begun(w)
    w.conn.set({ status: 'connecting' })
    w.conn.last.resolve({ t: 'direct.answer', re: 'r1', sdp: 'late' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(w.peers[0]?.answers).toEqual([])
  })
})

describe('the data channel', () => {
  it('sends candidates, and shows Direct or TURN once both ends are ready', async () => {
    const w = setup()
    const peer = await switched(w)
    peer.events.onCandidate('candidate:1', '0')
    expect(w.conn.sent).toContainEqual({ t: 'direct.ice', candidate: 'candidate:1', mid: '0' })
    expect(w.conn.sent).toContainEqual({ t: 'direct.ready', fp: FP })
    expect(w.paths.active()).toBe('direct')
    w.conn.emit({ t: 'direct.ice', candidate: 'candidate:9', mid: '0' })
    expect(peer.candidates).toEqual(['candidate:9'])
  })

  it('sends frames over the channel from then on, and takes frames from it', async () => {
    const w = setup()
    const peer = await switched(w)
    const frame = new Uint8Array(9).fill(0)
    frame[0] = 1
    w.paths.send(frame)
    expect(peer.sent).toHaveLength(1)
    expect(w.relayed).toHaveLength(0)
    const piece = new Uint8Array(10)
    piece.set(frame, 1)
    peer.events.onPiece(piece)
    expect(w.delivered).toHaveLength(1)
  })

  it('goes back to the relay when the channel closes, then tries again, three times at most', async () => {
    const w = setup()
    const peer = await switched(w)
    peer.events.onClosed()
    expect(getPath()).toBe('relay')
    expect(w.paths.active()).toBe('relay')
    expect(w.conn.sent.some((message) => message.t === 'direct.back')).toBe(true)
    expect(peer.closed).toBe(true)
    w.scheduler.fireMs(RETRY_MS)
    await until(() => w.peers.length === 2)
    w.scheduler.fireMs(OPEN_MS)
    await until(() => w.scheduler.pending.some((job) => job.ms === RETRY_MS))
    w.scheduler.fireMs(RETRY_MS)
    await until(() => w.peers.length === 3)
    w.scheduler.fireMs(OPEN_MS)
    expect(w.scheduler.pending.some((job) => job.ms === RETRY_MS)).toBe(false)
  })

  it('gives up on a channel that does not open in time', async () => {
    const w = setup()
    await answered(w)
    w.scheduler.fireMs(OPEN_MS)
    expect(w.peers[0]?.closed).toBe(true)
  })

  it('keeps a channel that did open past the open timer', async () => {
    const w = setup()
    const peer = await switched(w)
    w.scheduler.fireMs(OPEN_MS)
    expect(peer.closed).toBe(false)
  })

  it('does not try again once the session is not connected', async () => {
    const w = setup()
    const peer = await switched(w)
    w.conn.set({ status: 'locked' })
    expect(peer.closed).toBe(true)
    expect(getPath()).toBe('relay')
    expect(w.scheduler.pending.some((job) => job.ms === RETRY_MS)).toBe(false)
  })

  it('asks for the relay when a frame is missing', async () => {
    const w = setup()
    await switched(w)
    const late = new Uint8Array(9)
    late[0] = 1
    new DataView(late.buffer).setBigUint64(1, 5n)
    w.paths.merge()
    w.paths.receive(late)
    w.scheduler.fireMs(3000)
    expect(w.conn.sent.some((message) => message.t === 'direct.back')).toBe(true)
  })

  it('ignores the events of a channel it has replaced', async () => {
    const w = setup()
    const peer = await switched(w)
    w.conn.set({ status: 'connecting' })
    w.conn.set({ status: 'connected' })
    const before = w.conn.sent.length
    peer.events.onCandidate('late', '0')
    peer.events.onOpen()
    peer.events.onPiece(new Uint8Array([0, 1]))
    peer.events.onClosed()
    expect(w.conn.sent.length).toBe(before)
  })

  it('stop ends it for good', async () => {
    const w = setup()
    const peer = await switched(w)
    w.direct.stop()
    expect(peer.closed).toBe(true)
    w.conn.emit({ t: 'direct.ice', candidate: 'x', mid: '0' })
    expect(peer.candidates).toEqual([])
    w.conn.set({ status: 'connected' })
    expect(w.scheduler.pending.some((job) => job.ms === START_MS)).toBe(false)
  })

  it('still sends frames again when the laptop asks after the channel is gone', () => {
    const w = setup()
    const resend = vi.spyOn(w.paths, 'resend')
    w.conn.emit({ t: 'direct.back', next: 4 })
    expect(resend).toHaveBeenCalledWith(4n)
  })

  it('ignores signals when there is no channel', () => {
    const w = setup()
    w.conn.emit({ t: 'direct.ice', candidate: 'x', mid: '0' })
    w.conn.emit({ t: 'ok', re: 'x' })
    expect(w.conn.sent).toEqual([])
  })
})

describe('pathsHolder', () => {
  it('holds the paths of the current session', () => {
    const holder = pathsHolder()
    expect(holder.get()).toBeUndefined()
    const paths = {} as Paths
    holder.set(paths)
    expect(holder.get()).toBe(paths)
    holder.set(undefined)
    expect(holder.get()).toBeUndefined()
  })
})

describe('browserDirectDeps', () => {
  it('asks the relay for servers with the token and makes a WebRTC connection', async () => {
    const fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ iceServers: [{ urls: ['stun:a.example.com'] }] }),
    }))
    const made: unknown[] = []
    class Connection {
      constructor(config: unknown) {
        made.push(config)
      }
      createDataChannel() {
        return {}
      }
    }
    const win = {
      fetch,
      RTCPeerConnection: Connection,
      location: { origin: 'https://paste.example.com' },
    } as unknown as Window & typeof globalThis
    const deps = browserDirectDeps(win, { load: async () => ({ token: 'tok' }) }, 'old')
    expect(await deps.servers()).toEqual([{ urls: ['stun:a.example.com'] }])
    const first = browserDirectDeps(win, { load: async () => undefined }, 'start')
    await first.servers()
    expect(fetch).toHaveBeenCalledWith(
      'https://paste.example.com/api/ice',
      expect.objectContaining({ headers: { Authorization: 'Bearer tok' } }),
    )
    expect(fetch).toHaveBeenLastCalledWith(
      'https://paste.example.com/api/ice',
      expect.objectContaining({ headers: { Authorization: 'Bearer start' } }),
    )
    const events = { onCandidate: vi.fn(), onOpen: vi.fn(), onPiece: vi.fn(), onClosed: vi.fn() }
    expect(deps.createPeer([], events)).toBeDefined()
    expect(made).toEqual([{ iceServers: [] }])
    const bare = browserDirectDeps(
      { ...win, RTCPeerConnection: undefined } as never,
      { load: async () => undefined },
      'old',
    )
    expect(bare.createPeer([], events)).toBeUndefined()
  })
})
