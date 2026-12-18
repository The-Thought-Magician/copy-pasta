import { describe, expect, it, vi } from 'vitest'
import { createBrowserPeer, type PeerEvents } from './rtc.ts'

const FP = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(
  ':',
)

class FakeChannel {
  binaryType = ''
  readyState = 'open'
  sent: Uint8Array[] = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  send(bytes: Uint8Array) {
    this.sent.push(bytes)
  }
  close() {
    this.closed = true
  }
}

class FakeConnection {
  static last: FakeConnection
  config: unknown
  channel = new FakeChannel()
  localDescription: { sdp: string } | null = null
  remoteDescription: { sdp: string } | null = null
  connectionState = 'new'
  certificates: ArrayBuffer[] = []
  certificateFails = false
  noSctp = false
  candidates: unknown[] = []
  rejectCandidate = false
  closed = false
  stats = new Map<string, Record<string, unknown>>()
  onicecandidate: ((event: { candidate: unknown }) => void) | null = null
  onconnectionstatechange: (() => void) | null = null

  constructor(config: unknown) {
    this.config = config
    FakeConnection.last = this
  }
  get sctp() {
    return this.noSctp
      ? null
      : {
          transport: {
            getRemoteCertificates: () => {
              if (this.certificateFails) throw new Error('not allowed')
              return this.certificates
            },
          },
        }
  }
  createDataChannel() {
    return this.channel
  }
  async createOffer() {
    return { type: 'offer', sdp: `offer\r\na=fingerprint:sha-256 ${FP}\r\n` }
  }
  keepLocal = true
  async setLocalDescription(description: { sdp: string }) {
    if (this.keepLocal) this.localDescription = description
  }
  async setRemoteDescription(description: { sdp: string }) {
    this.remoteDescription = description
  }
  async addIceCandidate(candidate: unknown) {
    if (this.rejectCandidate) throw new Error('bad')
    this.candidates.push(candidate)
  }
  async getStats() {
    return {
      forEach: (visit: (report: Record<string, unknown>) => void) => {
        for (const report of this.stats.values()) visit(report)
      },
      get: (id: string) => this.stats.get(id),
    }
  }
  close() {
    this.closed = true
  }
}

function make() {
  const events = {
    onCandidate: vi.fn(),
    onOpen: vi.fn(),
    onPiece: vi.fn(),
    onClosed: vi.fn(),
  } satisfies PeerEvents
  const peer = createBrowserPeer(
    FakeConnection as unknown as typeof RTCPeerConnection,
    [{ urls: ['stun:s.example.com'] }],
    events,
  )
  return { events, peer, pc: FakeConnection.last }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('createBrowserPeer', () => {
  it('opens a binary data channel with the servers it was given', () => {
    const { pc } = make()
    expect(pc.config).toEqual({ iceServers: [{ urls: ['stun:s.example.com'] }] })
    expect(pc.channel.binaryType).toBe('arraybuffer')
  })

  it('makes an offer, takes the answer and reads the fingerprint of the offer', async () => {
    const { peer, pc } = make()
    expect(peer.localFingerprint()).toBeUndefined()
    expect(peer.remoteFingerprint()).toBeUndefined()
    expect(await peer.offer()).toContain('offer')
    expect(peer.localFingerprint()).toBe(FP)
    await peer.setAnswer(`answer\r\na=fingerprint:sha-256 ${FP.replace('00', 'AA')}\r\n`)
    expect(peer.remoteFingerprint()).toBe(FP.replace('00', 'AA'))
    pc.localDescription = null
    pc.keepLocal = false
    expect(await peer.offer()).toBe('')
  })

  it('reports candidates, and not the end marker', () => {
    const { events, pc } = make()
    pc.onicecandidate?.({ candidate: { candidate: 'candidate:1', sdpMid: '0' } })
    pc.onicecandidate?.({ candidate: { candidate: 'candidate:2', sdpMid: null } })
    pc.onicecandidate?.({ candidate: { candidate: '', sdpMid: '0' } })
    pc.onicecandidate?.({ candidate: null })
    expect(events.onCandidate.mock.calls).toEqual([
      ['candidate:1', '0'],
      ['candidate:2', '0'],
    ])
  })

  it('adds candidates, and ignores one the browser refuses', async () => {
    const { peer, pc } = make()
    peer.addCandidate('candidate:1', '0')
    pc.rejectCandidate = true
    peer.addCandidate('candidate:2', '0')
    await flush()
    expect(pc.candidates).toEqual([{ candidate: 'candidate:1', sdpMid: '0' }])
  })

  it('uses the certificate the channel really used, and falls back to the description', async () => {
    const { events, peer, pc } = make()
    await peer.offer()
    await peer.setAnswer(`answer\r\na=fingerprint:sha-256 ${FP}\r\n`)
    pc.certificates = [new Uint8Array([1, 2, 3]).buffer]
    pc.channel.onopen?.()
    await vi.waitFor(() => expect(events.onOpen).toHaveBeenCalledOnce())
    expect(peer.remoteFingerprint()).toMatch(/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/)
    expect(peer.remoteFingerprint()).not.toBe(FP)

    for (const change of [
      () => (pc.certificates = []),
      () => (pc.certificateFails = true),
      () => (pc.noSctp = true),
    ]) {
      change()
      pc.channel.onopen?.()
      await vi.waitFor(() => expect(peer.remoteFingerprint()).toBe(FP))
      pc.certificates = [new Uint8Array([1]).buffer]
      pc.certificateFails = false
      pc.noSctp = false
      pc.channel.onopen?.()
      await vi.waitFor(() => expect(peer.remoteFingerprint()).not.toBe(FP))
    }
  })

  it('passes on binary messages only, and the end once', () => {
    const { events, pc } = make()
    pc.channel.onmessage?.({ data: new Uint8Array([1, 2]).buffer })
    pc.channel.onmessage?.({ data: 'text' })
    expect(events.onPiece).toHaveBeenCalledOnce()
    pc.connectionState = 'connected'
    pc.onconnectionstatechange?.()
    expect(events.onClosed).not.toHaveBeenCalled()
    pc.connectionState = 'failed'
    pc.onconnectionstatechange?.()
    pc.connectionState = 'closed'
    pc.onconnectionstatechange?.()
    pc.channel.onclose?.()
    expect(events.onClosed).toHaveBeenCalledOnce()
  })

  it('sends only on an open channel', () => {
    const { peer, pc } = make()
    peer.send(new Uint8Array([1]))
    expect(pc.channel.sent).toEqual([new Uint8Array([1])])
    pc.channel.readyState = 'closing'
    expect(() => peer.send(new Uint8Array(1))).toThrow('not open')
  })

  it('says nothing after it was closed', async () => {
    const { events, peer, pc } = make()
    peer.close()
    expect(pc.closed).toBe(true)
    expect(pc.channel.closed).toBe(true)
    pc.onicecandidate?.({ candidate: { candidate: 'candidate:1', sdpMid: '0' } })
    pc.channel.onopen?.()
    await flush()
    pc.channel.onmessage?.({ data: new Uint8Array([1]).buffer })
    pc.channel.onclose?.()
    expect(events.onCandidate).not.toHaveBeenCalled()
    expect(events.onOpen).not.toHaveBeenCalled()
    expect(events.onPiece).not.toHaveBeenCalled()
    expect(events.onClosed).not.toHaveBeenCalled()
  })

  it('tells TURN from direct with the statistics of the chosen pair', async () => {
    const { peer, pc } = make()
    expect(await peer.kind()).toBe('direct')
    pc.stats.set('t', { type: 'transport', selectedCandidatePairId: 'p' })
    expect(await peer.kind()).toBe('direct')
    pc.stats.set('p', { type: 'candidate-pair', localCandidateId: 'l', remoteCandidateId: 'r' })
    pc.stats.set('l', { type: 'local-candidate', candidateType: 'host' })
    pc.stats.set('r', { type: 'remote-candidate', candidateType: 'srflx' })
    expect(await peer.kind()).toBe('direct')
    pc.stats.set('l', { type: 'local-candidate', candidateType: 'relay' })
    expect(await peer.kind()).toBe('turn')
    pc.stats.set('l', { type: 'local-candidate', candidateType: 'host' })
    pc.stats.set('r', { type: 'remote-candidate', candidateType: 'relay' })
    expect(await peer.kind()).toBe('turn')
    pc.stats.set('t', { type: 'transport' })
    expect(await peer.kind()).toBe('direct')
  })
})
