import { z } from 'zod'
import { ProtocolError } from './errors.ts'
import { MAX_FRAME } from './limits.ts'

// The messages of the feature `direct`. See docs/protocol.md, "Direct path".
export const FEATURE_DIRECT = 'direct'
export const MAX_SDP = 16 * 1024
export const MAX_CANDIDATE = 1024
export const STUN_DEFAULT = 'stun:stun.l.google.com:19302'

const re = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const sdp = z.string().min(1).max(MAX_SDP)
// SHA-256 of the DTLS certificate, as SDP writes it: 32 upper case hex pairs.
export const fingerprintSchema = z.string().regex(/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/)

export const directPhoneMessages = [
  z.strictObject({ t: z.literal('direct.offer'), re, sdp }),
] as const

export const directAgentMessages = [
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

const iceServer = z.strictObject({
  urls: z.array(z.string().min(1).max(256)).min(1).max(8),
  username: z.string().max(256).optional(),
  credential: z.string().max(256).optional(),
})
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
