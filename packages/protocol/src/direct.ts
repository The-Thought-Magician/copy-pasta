import { z } from 'zod'
import { ProtocolError } from './errors.ts'
import { MAX_FRAME } from './limits.ts'

// The messages of the feature `direct`. See docs/protocol.md, "Direct path".
export const FEATURE_DIRECT = 'direct'
// The laptop hands out the ICE servers itself, inside the encrypted session, and only while the phone is unlocked.
export const FEATURE_ICE = 'ice'
export const MAX_SDP = 16 * 1024
export const MAX_CANDIDATE = 1024
export const STUN_DEFAULT = 'stun:stun.l.google.com:19302'

const re = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const sdp = z.string().min(1).max(MAX_SDP)
// SHA-256 of the DTLS certificate, as SDP writes it: 32 upper case hex pairs.
export const fingerprintSchema = z.string().regex(/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/)

const iceServer = z.strictObject({
  urls: z.array(z.string().min(1).max(256)).min(1).max(8),
  username: z.string().max(256).optional(),
  credential: z.string().max(256).optional(),
})

export const directPhoneMessages = [
  z.strictObject({ t: z.literal('ice.get'), re }),
  z.strictObject({ t: z.literal('direct.offer'), re, sdp }),
] as const

export const directAgentMessages = [
  z.strictObject({ t: z.literal('ice.list'), re, iceServers: z.array(iceServer).max(4) }),
  z.strictObject({ t: z.literal('direct.answer'), re, sdp }),
] as const

export const directEitherMessages = [
  z.strictObject({
    t: z.literal('direct.ice'),
    candidate: z.string().min(1).max(MAX_CANDIDATE),
    mid: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),
  }),
  z.strictObject({ t: z.literal('direct.ready'), fp: fingerprintSchema }),
  z.strictObject({ t: z.literal('direct.back'), next: z.number().int().min(0) }),
] as const

export type DirectSignal = z.infer<(typeof directEitherMessages)[number]>

// The first sha-256 fingerprint in a session description, upper case, or undefined.
export function sdpFingerprint(text: string): string | undefined {
  const found = /^a=fingerprint:sha-256 ([0-9A-Fa-f:]+)\s*$/m.exec(text)?.[1]?.toUpperCase()
  return found !== undefined && fingerprintSchema.safeParse(found).success ? found : undefined
}

export const iceServersSchema = z.strictObject({ iceServers: z.array(iceServer).max(4) })
export type IceServer = z.infer<typeof iceServer>

export type Fetch = (
  url: string,
  init: { headers: Record<string, string>; signal?: AbortSignal },
) => Promise<{ ok: boolean; json(): Promise<unknown> }>

const STUN_ONLY: IceServer[] = [{ urls: [STUN_DEFAULT] }]

// Asks the relay for the ICE servers. A failure to get a good answer leaves the public STUN server, so the direct path still works.
export async function fetchIceServers(
  fetcher: Fetch,
  origin: string,
  token: string,
): Promise<IceServer[]> {
  try {
    const response = await fetcher(`${origin}/api/ice`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) return STUN_ONLY
    const parsed = iceServersSchema.safeParse(await response.json())
    // An empty list is an answer: the relay was told to use no STUN server.
    return parsed.success ? parsed.data.iceServers : STUN_ONLY
  } catch {
    return STUN_ONLY
  }
}

// A data channel message may be limited to 64 KiB, and a frame to 300 KiB, so a frame travels in pieces.
// The first byte of a piece is 1 when more follow and 0 for the last.
export const PIECE_SIZE = 16 * 1024

export function splitFrame(frame: Uint8Array, size = PIECE_SIZE): Uint8Array<ArrayBuffer>[] {
  const pieces: Uint8Array<ArrayBuffer>[] = []
  for (let at = 0; at === 0 || at < frame.length; at += size) {
    const part = frame.subarray(at, at + size)
    const piece = new Uint8Array(part.length + 1)
    piece[0] = at + size < frame.length ? 1 : 0
    piece.set(part, 1)
    pieces.push(piece)
  }
  return pieces
}

export function createReassembler(): (piece: Uint8Array) => Uint8Array<ArrayBuffer> | undefined {
  let parts: Uint8Array[] = []
  let size = 0
  return (piece) => {
    const flag = piece[0]
    if (piece.length === 0 || (flag !== 0 && flag !== 1)) throw new ProtocolError('invalid piece')
    size += piece.length - 1
    if (size > MAX_FRAME) throw new ProtocolError('frame too large')
    parts.push(piece.subarray(1))
    if (flag === 1) return undefined
    const frame = new Uint8Array(size)
    let at = 0
    for (const part of parts) {
      frame.set(part, at)
      at += part.length
    }
    parts = []
    size = 0
    return frame
  }
}

const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

// Addresses a phone or laptop must not be sent to by a list it did not write itself: its own machine, its own
// network, link-local, shared (carrier NAT), multicast and reserved ranges.
function blockedV4(a: number, b: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  )
}

function blockedHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '')
  if (name === 'localhost' || name.endsWith('.localhost')) return true
  const v4 = V4.exec(name)
  if (v4) return blockedV4(Number(v4[1]), Number(v4[2]))
  if (!name.startsWith('[')) return false
  const v6 = name.slice(1, -1)
  const mapped = /^::ffff:(\d{1,3})\.(\d{1,3})\./.exec(v6)
  if (mapped) return blockedV4(Number(mapped[1]), Number(mapped[2]))
  // Loopback and unspecified, unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8).
  return /^(::1?|f[cd][0-9a-f]{2}:.*|fe[89ab][0-9a-f]:.*|ff[0-9a-f]{2}:.*)$/.test(v6)
}

const SERVER_HOST = /^(?:stun|turn|turns):(\[[^\]]+\]|[^:/?]+)/

// The servers that are fine to use: a url whose host is an address in a blocked range is dropped, and a server
// left with no url goes with it. A name is not looked up: only an address that is written out can be judged here.
export function usableServers(servers: IceServer[]): IceServer[] {
  const out: IceServer[] = []
  for (const server of servers) {
    const urls = server.urls.filter((url) => {
      const host = SERVER_HOST.exec(url)?.[1]
      return host !== undefined && !blockedHost(host)
    })
    if (urls.length > 0) out.push({ ...server, urls })
  }
  return out
}
