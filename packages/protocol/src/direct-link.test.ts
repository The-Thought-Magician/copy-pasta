import { describe, expect, it } from 'vitest'
import type { DirectSignal } from './direct.ts'
import { createDirectLink, type PathName, type Peer } from './direct-link.ts'
import { encodeDataFrame } from './frame.ts'
import { createPaths } from './paths.ts'

const FP = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(
  ':',
)
const OTHER = FP.replace('00', 'FF')

function frame(counter: number, size = 4): Uint8Array<ArrayBuffer> {
  return encodeDataFrame(BigInt(counter), new Uint8Array(size).fill(counter))
}

function counterOf(bytes: Uint8Array): number {
  return Number(new DataView(bytes.buffer, bytes.byteOffset).getBigUint64(1))
}

type FakePeer = Peer & {
  sent: Uint8Array[]
  candidates: string[]
  closed: boolean
  kindIs: Promise<'direct' | 'turn'>
}

function fakePeer(over: Partial<Peer> = {}): FakePeer {
  const peer: FakePeer = {
    sent: [],
    candidates: [],
    closed: false,
    kindIs: Promise.resolve('direct'),
    localFingerprint: () => FP,
    remoteFingerprint: () => FP,
    addCandidate(candidate) {
      peer.candidates.push(candidate)
    },
    send(piece) {
      peer.sent.push(piece)
    },
    close() {
      peer.closed = true
    },
    kind: () => peer.kindIs,
    ...over,
  }
  return peer
}

function lone() {
  const delivered: Uint8Array[] = []
  const relayed: Uint8Array[] = []
  const signals: DirectSignal[] = []
  const pathNames: PathName[] = []
  const paths = createPaths({
    relay: (bytes) => void relayed.push(bytes),
    deliver: (bytes) => void delivered.push(bytes),
    schedule: () => () => undefined,
    failed: () => undefined,
  })
  const link = createDirectLink({
    paths,
    signal: (message) => void signals.push(message),
    onPath: (path) => void pathNames.push(path),
  })
  return { paths, link, delivered, relayed, signals, pathNames }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('switching to the data channel', () => {
  it('waits for the open channel, the remote description and a matching fingerprint', async () => {
    const { link, paths, signals, pathNames } = lone()
    const peer = fakePeer()
    link.attach(peer)
    link.handle({ t: 'direct.ready', fp: FP })
    link.opened()
    expect(signals).toEqual([{ t: 'direct.ready', fp: FP }])
    expect(paths.active()).toBe('relay')
    link.remoteSet()
    expect(paths.active()).toBe('direct')
    await flush()
    expect(pathNames).toEqual(['direct'])
    paths.send(frame(0, 40_000))
    expect(peer.sent.length).toBeGreaterThan(2)
  })

  it('reports TURN when the connection goes through a relay server', async () => {
    const { link, pathNames } = lone()
    const peer = fakePeer({ kind: () => Promise.resolve('turn') })
    link.attach(peer)
    link.remoteSet()
    link.opened()
    link.handle({ t: 'direct.ready', fp: FP })
    await flush()
    expect(pathNames).toEqual(['turn'])
  })

  it('reports Direct when the kind cannot be read, and nothing when it ended meanwhile', async () => {
    const first = lone()
    first.link.attach(fakePeer({ kind: () => Promise.reject(new Error('no stats')) }))
    first.link.remoteSet()
    first.link.opened()
    first.link.handle({ t: 'direct.ready', fp: FP })
    await flush()
    expect(first.pathNames).toEqual(['direct'])

    const second = lone()
    second.link.attach(fakePeer({ kind: () => Promise.resolve('turn') }))
    second.link.remoteSet()
    second.link.opened()
    second.link.handle({ t: 'direct.ready', fp: FP })
    second.link.lost()
    await flush()
    expect(second.pathNames).toEqual(['relay'])

    const third = lone()
    third.link.attach(fakePeer({ kind: () => Promise.reject(new Error('late')) }))
    third.link.remoteSet()
    third.link.opened()
    third.link.handle({ t: 'direct.ready', fp: FP })
    third.link.lost()
    await flush()
    expect(third.pathNames).toEqual(['relay'])
  })

  it('refuses a fingerprint that is not the one in the remote description', () => {
    const { link, paths, signals, pathNames } = lone()
    const peer = fakePeer()
    link.attach(peer)
    link.remoteSet()
    link.opened()
    link.handle({ t: 'direct.ready', fp: OTHER })
    expect(paths.active()).toBe('relay')
    expect(peer.closed).toBe(true)
    expect(signals.at(-1)).toEqual({ t: 'direct.back', next: 0 })
    expect(pathNames).toEqual(['relay'])
  })

  it('gives up when the peer cannot name its own fingerprint', () => {
    const { link, signals } = lone()
    const peer = fakePeer({ localFingerprint: () => undefined })
    link.attach(peer)
    link.opened()
    expect(peer.closed).toBe(true)
    expect(signals).toEqual([{ t: 'direct.back', next: 0 }])
  })

  it('does nothing when the channel opens or a signal comes with no peer', () => {
    const { link, signals, paths } = lone()
    link.opened()
    link.handle({ t: 'direct.ready', fp: FP })
    link.handle({ t: 'direct.ice', candidate: 'c', mid: '0' })
    link.remoteSet()
    expect(signals).toEqual([])
    expect(paths.active()).toBe('relay')
  })
})

describe('candidates', () => {
  it('are held until the remote description is set, then added in order', () => {
    const { link } = lone()
    const peer = fakePeer()
    link.attach(peer)
    link.handle({ t: 'direct.ice', candidate: 'one', mid: '0' })
    link.handle({ t: 'direct.ice', candidate: 'two', mid: '0' })
    expect(peer.candidates).toEqual([])
    link.remoteSet()
    link.handle({ t: 'direct.ice', candidate: 'three', mid: '0' })
    expect(peer.candidates).toEqual(['one', 'two', 'three'])
  })

  it('keep at most 64 waiting, and a refused one does not stop the rest', () => {
    const { link } = lone()
    const peer = fakePeer({
      addCandidate(candidate) {
        if (candidate === 'c0' || candidate === 'late') throw new Error('bad')
        peer.candidates.push(candidate)
      },
    })
    link.attach(peer)
    for (let i = 0; i < 70; i++) link.handle({ t: 'direct.ice', candidate: `c${i}`, mid: '0' })
    link.remoteSet()
    expect(peer.candidates).toHaveLength(63)
    link.handle({ t: 'direct.ice', candidate: 'late', mid: '0' })
    expect(peer.candidates).toHaveLength(63)
  })
})

describe('pieces from the channel', () => {
  it('are joined and put in order with the frames of the relay', () => {
    const { link, paths, delivered } = lone()
    link.attach(fakePeer())
    const direct = frame(1, 40_000)
    const pieces = [direct.subarray(0, 100), direct.subarray(100)]
    // Build the pieces the way the sender does.
    const first = new Uint8Array(101)
    first[0] = 1
    first.set(pieces[0] as Uint8Array, 1)
    const second = new Uint8Array(1 + (pieces[1] as Uint8Array).length)
    second.set(pieces[1] as Uint8Array, 1)
    link.piece(first)
    expect(delivered).toHaveLength(0)
    link.piece(second)
    expect(delivered).toHaveLength(0)
    paths.receive(frame(0))
    expect(delivered.map(counterOf)).toEqual([0, 1])
  })

  it('end the channel when a piece is bad', () => {
    const { link, signals } = lone()
    const peer = fakePeer()
    link.attach(peer)
    link.piece(new Uint8Array([9]))
    expect(peer.closed).toBe(true)
    expect(signals).toEqual([{ t: 'direct.back', next: 0 }])
  })
})

describe('falling back to the relay', () => {
  it('when the channel is lost: tells the other end once and closes the peer', () => {
    const { link, signals, pathNames, paths } = lone()
    const peer = fakePeer()
    link.attach(peer)
    paths.receive(frame(0))
    link.lost()
    link.lost()
    expect(signals).toEqual([{ t: 'direct.back', next: 1 }])
    expect(peer.closed).toBe(true)
    expect(pathNames).toEqual(['relay'])
  })

  it('when the other end says back: resends and answers once', () => {
    const { link, signals, paths, relayed } = lone()
    const peer = fakePeer()
    link.attach(peer)
    link.remoteSet()
    link.opened()
    link.handle({ t: 'direct.ready', fp: FP })
    paths.send(frame(0))
    paths.send(frame(1))
    link.handle({ t: 'direct.back', next: 1 })
    expect(relayed.map(counterOf)).toEqual([1])
    expect(signals.filter((s) => s.t === 'direct.back')).toEqual([{ t: 'direct.back', next: 0 }])
    link.handle({ t: 'direct.back', next: 0 })
    expect(signals.filter((s) => s.t === 'direct.back')).toHaveLength(1)
    expect(paths.active()).toBe('relay')
  })

  it('answers one back for each attempt, so that nobody can make it resend again and again', () => {
    const { link, paths, relayed } = lone()
    link.attach(fakePeer())
    paths.send(frame(0))
    link.handle({ t: 'direct.back', next: 0 })
    link.handle({ t: 'direct.back', next: 0 })
    link.handle({ t: 'direct.back', next: 0 })
    expect(relayed.map(counterOf)).toEqual([0])
    link.attach(fakePeer())
    link.handle({ t: 'direct.back', next: 0 })
    expect(relayed.map(counterOf)).toEqual([0])
  })

  it('tells the other end about a missing frame even without a peer', () => {
    const { link, signals } = lone()
    link.stalled()
    expect(signals).toEqual([{ t: 'direct.back', next: 0 }])
  })

  it('dispose says nothing', () => {
    const { link, signals } = lone()
    const peer = fakePeer()
    link.attach(peer)
    link.dispose()
    expect(signals).toEqual([])
    expect(peer.closed).toBe(true)
  })
})

describe('two ends', () => {
  function pair() {
    const net = { directUp: true, lost: [] as Uint8Array[] }
    const out = {
      a: [] as Uint8Array[],
      b: [] as Uint8Array[],
    }
    const relayQueue: (() => void)[] = []
    const ends: Record<'a' | 'b', ReturnType<typeof makeEnd>> = {} as never

    function makeEnd(name: 'a' | 'b', other: 'a' | 'b') {
      const paths = createPaths({
        relay: (bytes) => void relayQueue.push(() => ends[other].paths.receive(bytes)),
        deliver: (bytes) => void out[name].push(bytes),
        schedule: () => () => undefined,
        failed: () => undefined,
      })
      const link = createDirectLink({
        paths,
        signal: (message) =>
          relayQueue.push(() => {
            // Messages travel in sealed frames on the relay too; here they arrive in order with the frames.
            ends[other].link.handle(message)
          }),
        onPath: () => undefined,
      })
      const peer = fakePeer({
        send: (piece) => {
          if (net.directUp) ends[other].link.piece(piece)
          else net.lost.push(piece)
        },
      })
      paths.onStall(() => link.lost())
      return { paths, link, peer }
    }
    ends.a = makeEnd('a', 'b')
    ends.b = makeEnd('b', 'a')
    const settle = () => {
      while (relayQueue.length > 0) relayQueue.shift()?.()
    }
    return { net, out, ends, settle }
  }

  it('keeps every frame, in order, across the switch and a dead channel', () => {
    const { net, out, ends, settle } = pair()
    for (const end of [ends.a, ends.b]) {
      end.link.attach(end.peer)
      end.link.remoteSet()
    }
    ends.a.paths.send(frame(0))
    ends.a.link.opened()
    ends.b.link.opened()
    settle()
    expect(ends.a.paths.active()).toBe('direct')
    expect(ends.b.paths.active()).toBe('direct')
    for (let i = 1; i <= 3; i++) ends.a.paths.send(frame(i))
    settle()
    expect(out.b.map(counterOf)).toEqual([0, 1, 2, 3])

    net.directUp = false
    for (let i = 4; i <= 6; i++) ends.a.paths.send(frame(i))
    ends.b.paths.send(frame(0))
    ends.b.link.lost()
    settle()
    expect(ends.a.paths.active()).toBe('relay')
    ends.a.paths.send(frame(7))
    settle()
    expect(out.b.map(counterOf)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(out.a.map(counterOf)).toEqual([0])
  })
})
