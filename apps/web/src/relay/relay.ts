import http from 'node:http'
import type { Duplex } from 'node:stream'
import {
  AGENT_CHANNEL,
  connChannel,
  decodeToConn,
  encodeToAgent,
  MAX_FRAME,
  randomBytes,
  verifyToken,
} from '@copy-pasta/protocol'
import { type RawData, WebSocket, WebSocketServer } from 'ws'
import type { RelayConfig } from './config.ts'
import type { Bus } from './redis.ts'

// Three files at once can have four 256 KiB chunks each in flight, and terminal output comes on top.
export const DEFAULT_MAX_BUFFERED = 5 * 1024 * 1024

export type RelayOptions = {
  config: RelayConfig
  bus: Bus
  now?: () => number
  pingMs?: number
  lifetimeMs?: number
  maxPending?: number
  maxBuffered?: number
}

const SUBPROTOCOL = 'cp.v1'
const MAX_DURATION_MS = 800_000
const EARLY_CLOSE_MS = 15_000

const GOING_AWAY = 1012
const INTERNAL_ERROR = 1011
const TRY_LATER = 1013
const BAD_FRAME = 4400
const NO_AGENT = 4404
const AGENT_CLOSED = 4410

function refuse(socket: Duplex, status: number, text: string): void {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

function tokenOf(header: string | undefined): string | undefined {
  const parts = header?.split(',').map((part) => part.trim())
  return parts?.length === 2 && parts[0] === SUBPROTOCOL ? parts[1] : undefined
}

export function createRelay(options: RelayOptions): http.Server {
  const { config, bus } = options
  const now = options.now ?? Date.now
  const pingMs = options.pingMs ?? 25_000
  const lifetimeMs = options.lifetimeMs ?? MAX_DURATION_MS - EARLY_CLOSE_MS
  const maxPending = options.maxPending ?? 64
  const maxBuffered = options.maxBuffered ?? DEFAULT_MAX_BUFFERED

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME,
    perMessageDeflate: false,
    handleProtocols: () => SUBPROTOCOL,
  })

  bus.onLost(() => {
    for (const ws of wss.clients) ws.close(INTERNAL_ERROR)
  })

  function attach(ws: WebSocket, sub: string): void {
    const conn = randomBytes(16)
    const channel = connChannel(conn)
    let pending = 0
    let chain: Promise<void> = Promise.resolve()
    let alive = true

    const end = (code: number): void => {
      if (ws.readyState === WebSocket.OPEN) ws.close(code)
    }
    const enqueue = (task: () => Promise<void>): void => {
      pending++
      chain = chain
        .then(task)
        .catch(() => end(INTERNAL_ERROR))
        .finally(() => {
          pending--
        })
    }
    const toAgent = async (message: Parameters<typeof encodeToAgent>[0]): Promise<void> => {
      if ((await bus.publish(AGENT_CHANNEL, encodeToAgent(message))) === 0) end(NO_AGENT)
    }

    ws.on('error', () => {})
    ws.on('pong', () => {
      alive = true
    })
    const pinger = setInterval(() => {
      if (!alive) {
        ws.terminate()
        return
      }
      alive = false
      ws.ping()
    }, pingMs)
    const limit = setTimeout(() => end(GOING_AWAY), lifetimeMs)

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (!isBinary) {
        end(BAD_FRAME)
        return
      }
      if (pending >= maxPending) {
        end(TRY_LATER)
        return
      }
      const frame = new Uint8Array(data as Buffer)
      enqueue(() => toAgent({ event: 'data', conn, data: frame }))
    })

    ws.on('close', () => {
      clearInterval(pinger)
      clearTimeout(limit)
      pending = 0
      enqueue(async () => {
        try {
          await bus.unsubscribe(channel)
        } finally {
          await toAgent({ event: 'close', conn })
        }
      })
    })

    const fromAgent = (bytes: Uint8Array): void => {
      let message: ReturnType<typeof decodeToConn>
      try {
        message = decodeToConn(bytes)
      } catch {
        return
      }
      if (message.event === 'close') {
        end(AGENT_CLOSED)
        return
      }
      if (ws.readyState !== WebSocket.OPEN) return
      if (ws.bufferedAmount + message.data.length > maxBuffered) {
        end(TRY_LATER)
        return
      }
      ws.send(message.data, { binary: true })
    }

    enqueue(async () => {
      await bus.subscribe(channel, fromAgent)
      await toAgent({ event: 'open', conn, sub })
    })
  }

  const server = http.createServer((_req, res) => {
    res.writeHead(426, { 'Content-Length': 0 }).end()
  })

  server.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => {})
    if (req.headers.origin !== config.appOrigin) {
      refuse(socket, 403, 'Forbidden')
      return
    }
    const claims = await verifyToken(
      config.secret,
      tokenOf(req.headers['sec-websocket-protocol']),
      now(),
    )
    if (!claims) {
      refuse(socket, 401, 'Unauthorized')
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => attach(ws, claims.sub))
  })

  return server
}
