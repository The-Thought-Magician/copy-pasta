import type { AddressInfo } from 'node:net'
import {
  AGENT_CHANNEL,
  connChannel,
  decodeToAgent,
  encodeToConn,
  signToken,
  type ToAgent,
} from '@copy-pasta/protocol'
import WebSocket from 'ws'
import { createRedisBus } from '../src/relay/redis.ts'
import { createRelay, type RelayOptions } from '../src/relay/relay.ts'
import { FakeRedis } from './fake-redis.ts'

export const SECRET = 'relay-secret-relay-secret-relay-secret'
export const ORIGIN = 'https://paste.example.com'

export async function startRelay(overrides: Partial<RelayOptions> = {}) {
  FakeRedis.reset()
  const server = createRelay({
    config: { redisUrl: 'redis://relay', secret: SECRET, appOrigin: ORIGIN },
    bus: createRedisBus('redis://relay', FakeRedis),
    ...overrides,
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const agentBus = createRedisBus('redis://agent', FakeRedis)
  const toAgent: ToAgent[] = []
  await agentBus.subscribe(AGENT_CHANNEL, (bytes) => toAgent.push(decodeToAgent(bytes)))
  const clients = new Set<WebSocket>()

  async function connect(
    options: {
      sub?: string
      origin?: string | null
      protocols?: string[]
      exp?: number
      autoPong?: boolean
    } = {},
  ): Promise<WebSocket> {
    const token = await signToken(SECRET, {
      sub: options.sub ?? 'device:d1',
      exp: options.exp ?? Date.now() + 60_000,
    })
    const headers: Record<string, string> = {}
    if (options.origin !== null) headers.Origin = options.origin ?? ORIGIN
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/api/ws`,
      options.protocols ?? ['cp.v1', token],
      {
        headers,
        autoPong: options.autoPong ?? true,
      },
    )
    clients.add(ws)
    return ws
  }

  return {
    port,
    server,
    toAgent,
    agentBus,
    connect,
    async stop() {
      for (const ws of clients) ws.terminate()
      await new Promise((resolve) => server.close(resolve))
    },
    sendToConn(conn: Uint8Array, message: Parameters<typeof encodeToConn>[0]) {
      return agentBus.publish(connChannel(conn), encodeToConn(message))
    },
  }
}

export function opened(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', resolve)
    ws.once('error', reject)
  })
}

export function closed(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => ws.once('close', (code) => resolve(code)))
}

export function refused(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => {
    ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
    ws.once('error', () => {})
  })
}

export function nextMessage(ws: WebSocket): Promise<Uint8Array> {
  return new Promise((resolve) =>
    ws.once('message', (data: Buffer) => resolve(new Uint8Array(data))),
  )
}

export async function until(check: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not met')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

export type Relay = Awaited<ReturnType<typeof startRelay>>
