import { describe, expect, it, vi } from 'vitest'
import {
  createReassembler,
  type Fetch,
  fetchIceServers,
  iceServersSchema,
  MAX_SDP,
  PIECE_SIZE,
  STUN_DEFAULT,
  sdpFingerprint,
  splitFrame,
  usableServers,
} from './direct.ts'
import { type AgentMessage, decodeMessage, encodeMessage } from './messages.ts'

const FP = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(
  ':',
)

describe('sdpFingerprint', () => {
  it('reads the sha-256 fingerprint in upper case', () => {
    const sdp = `v=0\r\na=fingerprint:sha-256 ${FP.toLowerCase()}\r\na=setup:actpass\r\n`
    expect(sdpFingerprint(sdp)).toBe(FP)
  })

  it('returns undefined when there is none or it is malformed', () => {
    expect(sdpFingerprint('v=0\r\n')).toBeUndefined()
    expect(sdpFingerprint('a=fingerprint:sha-256 AA:BB\r\n')).toBeUndefined()
    expect(sdpFingerprint(`a=fingerprint:sha-1 ${FP}\r\n`)).toBeUndefined()
  })
})

describe('direct messages', () => {
  it('round trip in the right direction only', () => {
    const offer = { t: 'direct.offer', re: 'r1', sdp: 'v=0' } as const
    expect(decodeMessage(encodeMessage(offer), 'phone')).toEqual(offer)
    expect(() => decodeMessage(encodeMessage(offer), 'agent')).toThrow()
    const answer = { t: 'direct.answer', re: 'r1', sdp: 'v=0' } as const
    expect(decodeMessage(encodeMessage(answer), 'agent')).toEqual(answer)
    expect(() => decodeMessage(encodeMessage(answer), 'phone')).toThrow()
    for (const message of [
      { t: 'direct.ice', candidate: 'candidate:1 1 UDP 1 10.0.0.1 5000 typ host', mid: '0' },
      { t: 'direct.ready', fp: FP },
      { t: 'direct.back', next: 7 },
    ] as const) {
      expect(decodeMessage(encodeMessage(message), 'phone')).toEqual(message)
      expect(decodeMessage(encodeMessage(message), 'agent')).toEqual(message)
    }
  })

  it('rejects extra fields, a bad fingerprint, a negative counter and a huge description', () => {
    expect(() => encodeMessage({ t: 'direct.back', next: -1 })).toThrow()
    expect(() => encodeMessage({ t: 'direct.ready', fp: 'AA' })).toThrow()
    expect(() =>
      encodeMessage({ t: 'direct.offer', re: 'r', sdp: 'x'.repeat(MAX_SDP + 1) }),
    ).toThrow()
    const extra = { t: 'direct.back', next: 1, more: 1 } as never
    expect(() => encodeMessage(extra)).toThrow()
  })
})

describe('splitFrame and createReassembler', () => {
  it('rebuilds frames of every size, one after another', () => {
    const reassemble = createReassembler()
    for (const size of [0, 1, PIECE_SIZE - 1, PIECE_SIZE, PIECE_SIZE + 1, 5 * PIECE_SIZE + 3]) {
      const frame = Uint8Array.from({ length: size }, (_, i) => i % 251)
      const pieces = splitFrame(frame)
      expect(pieces.every((piece) => piece.length <= PIECE_SIZE + 1)).toBe(true)
      const out = pieces.map((piece) => reassemble(piece))
      expect(out.slice(0, -1).every((part) => part === undefined)).toBe(true)
      expect(out.at(-1)).toEqual(frame)
    }
  })

  it('refuses an empty piece, an unknown flag and a frame over the limit', () => {
    expect(() => createReassembler()(new Uint8Array(0))).toThrow('invalid piece')
    expect(() => createReassembler()(new Uint8Array([2, 1]))).toThrow('invalid piece')
    const reassemble = createReassembler()
    const big = new Uint8Array(PIECE_SIZE + 1)
    big[0] = 1
    expect(() => {
      for (let i = 0; i < 30; i++) reassemble(big)
    }).toThrow('frame too large')
  })
})

describe('fetchIceServers', () => {
  const stun = [{ urls: [STUN_DEFAULT] }]
  const turn = {
    iceServers: [{ urls: ['turn:turn.example.com:3478'], username: '1:d', credential: 'c' }],
  }
  const answer = (ok: boolean, body: unknown): Fetch =>
    vi.fn(async () => ({ ok, json: async () => body }))

  it('asks /api/ice with the token and returns what the relay says', async () => {
    const fetcher = answer(true, turn)
    expect(await fetchIceServers(fetcher, 'https://paste.example.com', 'tok')).toEqual(
      turn.iceServers,
    )
    expect(fetcher).toHaveBeenCalledWith(
      'https://paste.example.com/api/ice',
      expect.objectContaining({ headers: { Authorization: 'Bearer tok' } }),
    )
  })

  it('falls back to the public STUN server on any failure or odd answer', async () => {
    expect(await fetchIceServers(answer(false, {}), 'https://x', 't')).toEqual(stun)
    expect(await fetchIceServers(answer(true, { nope: 1 }), 'https://x', 't')).toEqual(stun)
    const failing: Fetch = async () => {
      throw new Error('offline')
    }
    expect(await fetchIceServers(failing, 'https://x', 't')).toEqual(stun)
  })

  it('keeps an empty list, which is how the relay says there is no server at all', async () => {
    expect(await fetchIceServers(answer(true, { iceServers: [] }), 'https://x', 't')).toEqual([])
  })

  it('has a strict schema', () => {
    expect(iceServersSchema.safeParse({ iceServers: [{ urls: [] }] }).success).toBe(false)
  })
})

describe('usableServers', () => {
  const turn = (url: string) => ({ urls: [url], username: 'u', credential: 'c' })

  it('keeps public addresses and names', () => {
    const list = [
      { urls: ['stun:stun.example.com:3478'] },
      turn('turn:203.0.113.7:3478?transport=udp'),
      turn('turns:turn.example.com:5349'),
      turn('turn:[2001:db8::1]:3478'),
      turn('turn:172.32.0.1'),
      turn('turn:100.63.0.1'),
    ]
    expect(usableServers(list)).toEqual(list)
  })

  it.each([
    'turn:127.0.0.1:3478',
    'turn:10.1.2.3',
    'turn:192.168.1.5:3478',
    'turn:172.16.0.1',
    'turn:172.31.255.1',
    'turn:169.254.1.1',
    'turn:100.64.0.1',
    'turn:100.127.255.1',
    'turn:0.0.0.0',
    'turn:224.0.0.1',
    'turn:255.255.255.255',
    'turn:localhost:3478',
    'turn:LOCALHOST.:3478',
    'turn:box.localhost',
    'turn:[::1]:3478',
    'turn:[::]',
    'turn:[fe80::1]',
    'turn:[fc00::1]',
    'turn:[fd12:3456::1]',
    'turn:[ff02::1]',
    'turn:[::ffff:10.0.0.1]',
    'turn:[::ffff:127.0.0.1]',
    'stun:192.168.0.1:3478',
  ])('drops %s', (url) => {
    expect(usableServers([turn(url)])).toEqual([])
  })

  it('drops a url that is not a server url, and only the bad urls of a server', () => {
    expect(usableServers([turn('http://x')])).toEqual([])
    expect(usableServers([{ urls: ['stun:10.0.0.1', 'stun:stun.example.com'] }])).toEqual([
      { urls: ['stun:stun.example.com'] },
    ])
  })
})

describe('the ice messages', () => {
  it('are one request and one answer, and take no other field', () => {
    const list: AgentMessage = {
      t: 'ice.list',
      re: 'a',
      iceServers: [{ urls: ['stun:s.example.com'] }],
    }
    expect(decodeMessage(encodeMessage({ t: 'ice.get', re: 'a' }), 'phone')).toEqual({
      t: 'ice.get',
      re: 'a',
    })
    expect(decodeMessage(encodeMessage(list), 'agent')).toEqual(list)
    expect(() => encodeMessage({ t: 'ice.get', re: 'a', x: 1 } as never)).toThrow()
  })
})
