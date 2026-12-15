import { concat, fromUtf8, toHex, utf8 } from './bytes.ts'
import { ProtocolError } from './errors.ts'
import { MAX_FRAME } from './limits.ts'
import { subSchema } from './token.ts'

export const AGENT_CHANNEL = 'cp:agent'

export type ToAgent =
  | { event: 'open'; conn: Uint8Array; sub: string }
  | { event: 'data'; conn: Uint8Array; data: Uint8Array }
  | { event: 'close'; conn: Uint8Array }

export type ToConn = { event: 'data'; data: Uint8Array } | { event: 'close' }

const OPEN = 0
const DATA = 1
const CLOSE = 2

function checkConn(conn: Uint8Array): void {
  if (conn.length !== 16) throw new ProtocolError('invalid connection id')
}

function checkSub(sub: string): string {
  if (!subSchema.safeParse(sub).success) throw new ProtocolError('invalid sub')
  return sub
}

function checkData(data: Uint8Array): Uint8Array {
  if (data.length > MAX_FRAME) throw new ProtocolError('data too large')
  return data
}

export function connChannel(conn: Uint8Array): string {
  checkConn(conn)
  return `cp:conn:${toHex(conn)}`
}

export function encodeToAgent(message: ToAgent): Uint8Array<ArrayBuffer> {
  checkConn(message.conn)
  if (message.event === 'open') {
    return concat(new Uint8Array([OPEN]), message.conn, utf8(checkSub(message.sub)))
  }
  if (message.event === 'data') {
    return concat(new Uint8Array([DATA]), message.conn, checkData(message.data))
  }
  return concat(new Uint8Array([CLOSE]), message.conn)
}

export function decodeToAgent(bytes: Uint8Array): ToAgent {
  if (bytes.length < 17) throw new ProtocolError('invalid bus message')
  const event = bytes[0]
  const conn = new Uint8Array(bytes.subarray(1, 17))
  const body = bytes.subarray(17)
  if (event === OPEN) return { event: 'open', conn, sub: checkSub(fromUtf8(body)) }
  if (event === DATA) return { event: 'data', conn, data: new Uint8Array(checkData(body)) }
  if (event === CLOSE && body.length === 0) return { event: 'close', conn }
  throw new ProtocolError('invalid bus message')
}

export function encodeToConn(message: ToConn): Uint8Array<ArrayBuffer> {
  if (message.event === 'data') return concat(new Uint8Array([DATA]), checkData(message.data))
  return new Uint8Array([CLOSE])
}

export function decodeToConn(bytes: Uint8Array): ToConn {
  if (bytes.length === 0) throw new ProtocolError('invalid bus message')
  const event = bytes[0]
  const body = bytes.subarray(1)
  if (event === DATA) return { event: 'data', data: new Uint8Array(checkData(body)) }
  if (event === CLOSE && body.length === 0) return { event: 'close' }
  throw new ProtocolError('invalid bus message')
}
