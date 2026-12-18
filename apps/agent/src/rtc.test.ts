import { type IceServer, sdpFingerprint, splitFrame } from '@copy-pasta/protocol'
import { PeerConnection } from 'node-datachannel'
import { describe, expect, it, vi } from 'vitest'
import { createRtcHost, type PeerEvents, type RtcLib, toRtcServers } from './rtc.ts'

describe('toRtcServers', () => {
  it('leaves out a server on this machine or this network', () => {
    const login = { username: 'u', credential: 'c' }
    expect(
      toRtcServers([
        { urls: ['stun:192.168.1.2:3478'] },
        { urls: ['turn:127.0.0.1:3478'], ...login },
        { urls: ['turn:turn.example.com:3478?transport=udp', 'turn:10.0.0.5'], ...login },
      ]),
    ).toEqual([
      {
        hostname: 'turn.example.com',
        port: 3478,
        username: 'u',
        password: 'c',
        relayType: 'TurnUdp',
      },
    ])
  })

  it('keeps STUN as it is and splits TURN into parts, so a colon in the user name is safe', () => {
    const servers: IceServer[] = [
      { urls: ['stun:stun.example.com:19302'] },
      {
        urls: [
          'turn:turn.example.com:3478?transport=udp',
          'turn:turn.example.com?transport=tcp',
          'turns:[2001:db8::1]:5349?transport=tcp',
          'turns:turn.example.com',
          'http://not-a-server',
          'turn:turn.example.com:3478?transport=sctp',
        ],
        username: '1700000000:dev',
        credential: 'secret',
      },
      { urls: ['turn:nologin.example.com'] },
    ]
    expect(toRtcServers(servers)).toEqual([
      'stun:stun.example.com:19302',
      {
        hostname: 'turn.example.com',
        port: 3478,
        username: '1700000000:dev',
        password: 'secret',
        relayType: 'TurnUdp',
      },
      {
        hostname: 'turn.example.com',
        port: 3478,
        username: '1700000000:dev',
        password: 'secret',
        relayType: 'TurnTcp',
      },
      {
        hostname: '2001:db8::1',
        port: 5349,
        username: '1700000000:dev',
        password: 'secret',
        relayType: 'TurnTls',
      },
      {
        hostname: 'turn.example.com',
        port: 5349,
        username: '1700000000:dev',
        password: 'secret',
        relayType: 'TurnTls',
      },
    ])
  })
})

type Handlers = Record<string, (...args: never[]) => void>

class FakeChannel {
  handlers: Handlers = {}
  open = true
  sent: Uint8Array[] = []
  accepts = true
  closed = false
  onMessage(cb: (...args: never[]) => void) {
    this.handlers.message = cb
  }
  onClosed(cb: () => void) {
    this.handlers.closed = cb
  }
  onOpen(cb: () => void) {
    this.handlers.open = cb
  }
  isOpen = () => this.open
  sendMessageBinary = (piece: Uint8Array) => {
    this.sent.push(piece)
    return this.accepts
  }
  close = () => {
    this.closed = true
  }
}

class FakeConnection {
  static last: FakeConnection
  handlers: Handlers = {}
  config: unknown
  remote: [string, string] | undefined
  candidates: [string, string][] = []
  local: { sdp: string } | null = { sdp: 'a=fingerprint:sha-256 AA' }
  fingerprint: { value: string; algorithm: string } = { value: 'aa:bb', algorithm: 'sha-256' }
  pair: { local: { type: string }; remote: { type: string } } | null = null
  closed = false
  closeFails = false
  constructor(_name: string, config: unknown) {
    this.config = config
    FakeConnection.last = this
  }
  onLocalDescription(cb: (...args: never[]) => void) {
    this.handlers.description = cb
  }
  onLocalCandidate(cb: (...args: never[]) => void) {
    this.handlers.candidate = cb
  }
  onStateChange(cb: (...args: never[]) => void) {
    this.handlers.state = cb
  }
  onDataChannel(cb: (...args: never[]) => void) {
    this.handlers.channel = cb
  }
  setRemoteDescription(sdp: string, type: string) {
    this.remote = [sdp, type]
  }
  addRemoteCandidate(candidate: string, mid: string) {
    this.candidates.push([candidate, mid])
  }
  localDescription = () => this.local
  remoteFingerprint = () => this.fingerprint
  getSelectedCandidatePair = () => this.pair
  close = () => {
    this.closed = true
    if (this.closeFails) throw new Error('already closed')
  }
  fire(name: string, ...args: unknown[]): void {
    ;(this.handlers[name] as (...args: unknown[]) => void)(...args)
  }
}

function events() {
  const seen = {
    answer: vi.fn(),
    candidate: vi.fn(),
    open: vi.fn(),
    piece: vi.fn(),
    closed: vi.fn(),
  }
  const out: PeerEvents = {
    onAnswer: seen.answer,
    onCandidate: seen.candidate,
    onOpen: seen.open,
    onPiece: seen.piece,
    onClosed: seen.closed,
  }
  return { seen, out }
}

function accept() {
  const { seen, out } = events()
  const peer = createRtcHost({ PeerConnection: FakeConnection } as unknown as RtcLib).accept(
    'offer-sdp',
    [],
    out,
  )
  return { seen, peer, pc: FakeConnection.last }
}

describe('createRtcHost with a stand-in library', () => {
  it('sets the offer and passes the answer and candidates on', () => {
    const { seen, pc } = accept()
    expect(pc.remote).toEqual(['offer-sdp', 'offer'])
    pc.fire('description', 'answer-sdp', 'answer')
    pc.fire('description', 'x', 'offer')
    pc.fire('candidate', 'candidate:1', '0')
    expect(seen.answer).toHaveBeenCalledOnce()
    expect(seen.answer).toHaveBeenCalledWith('answer-sdp')
    expect(seen.candidate).toHaveBeenCalledWith('candidate:1', '0')
  })

  it('reports an open channel, its messages (not text) and the end of the channel once', () => {
    const { seen, pc } = accept()
    const channel = new FakeChannel()
    pc.fire('channel', channel)
    const second = new FakeChannel()
    pc.fire('channel', second)
    expect(second.closed).toBe(true)
    channel.handlers.open?.()
    channel.handlers.message?.(Buffer.from([1, 2]) as never)
    channel.handlers.message?.('text' as never)
    expect(seen.open).toHaveBeenCalledOnce()
    expect(seen.piece).toHaveBeenCalledOnce()
    expect(seen.piece.mock.calls[0]?.[0]).toEqual(new Uint8Array([1, 2]))
    channel.handlers.closed?.()
    pc.fire('state', 'closed')
    pc.fire('state', 'failed')
    expect(seen.closed).toHaveBeenCalledOnce()
  })

  it('says nothing after it was closed', () => {
    const { seen, peer, pc } = accept()
    const channel = new FakeChannel()
    pc.fire('channel', channel)
    peer.close()
    expect(channel.closed).toBe(true)
    expect(pc.closed).toBe(true)
    pc.fire('description', 'a', 'answer')
    pc.fire('candidate', 'c', '0')
    channel.handlers.open?.()
    channel.handlers.message?.(Buffer.from([1]) as never)
    channel.handlers.closed?.()
    expect(seen.answer).not.toHaveBeenCalled()
    expect(seen.candidate).not.toHaveBeenCalled()
    expect(seen.open).not.toHaveBeenCalled()
    expect(seen.piece).not.toHaveBeenCalled()
    expect(seen.closed).not.toHaveBeenCalled()
  })

  it('does not mind closing twice', () => {
    const { peer, pc } = accept()
    pc.closeFails = true
    expect(() => peer.close()).not.toThrow()
  })

  it('sends on an open channel and throws when it cannot', () => {
    const { peer, pc } = accept()
    expect(() => peer.send(new Uint8Array(1))).toThrow('not open')
    const channel = new FakeChannel()
    pc.fire('channel', channel)
    peer.send(new Uint8Array([5]))
    expect(channel.sent).toEqual([new Uint8Array([5])])
    channel.accepts = false
    expect(() => peer.send(new Uint8Array(1))).toThrow('not open')
    channel.accepts = true
    channel.open = false
    expect(() => peer.send(new Uint8Array(1))).toThrow('not open')
  })

  it('reads the fingerprints and passes candidates to the library', () => {
    const { peer, pc } = accept()
    expect(peer.localFingerprint()).toBeUndefined()
    pc.local = { sdp: `a=fingerprint:sha-256 ${'AA:'.repeat(31)}AA\r\n` }
    expect(peer.localFingerprint()).toBe(`${'AA:'.repeat(31)}AA`)
    pc.local = null
    expect(peer.localFingerprint()).toBeUndefined()
    expect(peer.remoteFingerprint()).toBe('AA:BB')
    pc.fingerprint = { value: 'aa', algorithm: 'sha-1' }
    expect(peer.remoteFingerprint()).toBeUndefined()
    peer.addCandidate('candidate:1', '0')
    expect(pc.candidates).toEqual([['candidate:1', '0']])
  })

  it('says TURN when either end of the chosen pair is a relay', async () => {
    const { peer, pc } = accept()
    expect(await peer.kind()).toBe('direct')
    pc.pair = { local: { type: 'host' }, remote: { type: 'srflx' } }
    expect(await peer.kind()).toBe('direct')
    pc.pair = { local: { type: 'relay' }, remote: { type: 'host' } }
    expect(await peer.kind()).toBe('turn')
    pc.pair = { local: { type: 'host' }, remote: { type: 'relay' } }
    expect(await peer.kind()).toBe('turn')
  })
})

describe('createRtcHost with node-datachannel, on this machine only', () => {
  it('answers a real offer and moves frames both ways', async () => {
    const phone = new PeerConnection('phone', { iceServers: [] })
    const host = createRtcHost({ PeerConnection })
    let peer: ReturnType<typeof host.accept> | undefined
    const early: [string, string][] = []
    let open: () => void = () => undefined
    let piece: (bytes: Uint8Array) => void = () => undefined
    const opened = new Promise<void>((resolve) => (open = resolve))
    const firstPiece = new Promise<Uint8Array>((resolve) => (piece = resolve))
    const out: PeerEvents = {
      onAnswer: (sdp) => phone.setRemoteDescription(sdp, 'answer'),
      onCandidate: (candidate, mid) => phone.addRemoteCandidate(candidate, mid),
      onOpen: () => open(),
      onPiece: (bytes) => piece(bytes),
      onClosed: () => undefined,
    }
    phone.onLocalDescription((sdp, type) => {
      if (type !== 'offer') return
      peer = host.accept(sdp, [], out)
      for (const [candidate, mid] of early) peer.addCandidate(candidate, mid)
    })
    phone.onLocalCandidate((candidate, mid) => {
      if (peer) peer.addCandidate(candidate, mid)
      else early.push([candidate, mid])
    })
    const channel = phone.createDataChannel('cp')
    const closedByPhone = new Promise<void>((resolve) => channel.onClosed(resolve))
    const phoneGot = new Promise<Uint8Array>((resolve) => {
      channel.onMessage((message) => resolve(new Uint8Array(message as Buffer)))
    })
    await opened

    expect(peer?.localFingerprint()).toMatch(/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/)
    expect(peer?.remoteFingerprint()).toBe(sdpFingerprint(phone.localDescription()?.sdp ?? ''))
    expect(await peer?.kind()).toBe('direct')

    const pieces = splitFrame(Uint8Array.from({ length: 50_000 }, (_, i) => i % 256))
    for (const one of pieces) channel.sendMessageBinary(one)
    expect(await firstPiece).toEqual(pieces[0])
    peer?.send(new Uint8Array([9, 8, 7]))
    expect(await phoneGot).toEqual(new Uint8Array([9, 8, 7]))

    peer?.close()
    await closedByPhone
    phone.close()
  }, 20_000)
})
