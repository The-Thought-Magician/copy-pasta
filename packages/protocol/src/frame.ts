import { concat, fromUtf8, utf8 } from './bytes.ts'
import { ProtocolError } from './errors.ts'
import { FRAME_OVERHEAD, MAX_FRAME } from './limits.ts'

export type Frame =
  { kind: 0; value: unknown } | { kind: 1; counter: bigint; ciphertext: Uint8Array<ArrayBuffer> }

function checked(frame: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  if (frame.length > MAX_FRAME) throw new ProtocolError('frame too large')
  return frame
}

export function encodeControlFrame(value: object): Uint8Array<ArrayBuffer> {
  return checked(concat(new Uint8Array([0]), utf8(JSON.stringify(value))))
}

export function encodeDataFrame(counter: bigint, ciphertext: Uint8Array): Uint8Array<ArrayBuffer> {
  if (counter < 0n || counter >= 2n ** 64n) throw new ProtocolError('invalid counter')
  const head = new Uint8Array(9)
  head[0] = 1
  new DataView(head.buffer).setBigUint64(1, counter)
  return checked(concat(head, ciphertext))
}

export function decodeFrame(bytes: Uint8Array): Frame {
  if (bytes.length > MAX_FRAME) throw new ProtocolError('frame too large')
  if (bytes.length === 0) throw new ProtocolError('empty frame')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const kind = view.getUint8(0)
  if (kind === 0) {
    try {
      return { kind, value: JSON.parse(fromUtf8(bytes.subarray(1))) }
    } catch {
      throw new ProtocolError('invalid control frame')
    }
  }
  if (kind === 1 && bytes.length >= FRAME_OVERHEAD) {
    return { kind, counter: view.getBigUint64(1), ciphertext: new Uint8Array(bytes.subarray(9)) }
  }
  throw new ProtocolError('invalid frame')
}
