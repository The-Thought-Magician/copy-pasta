// @vitest-environment node
import http from 'node:http'
import { PassThrough } from 'node:stream'
import { AGENT_CHANNEL, connChannel, MAX_FRAME, toHex } from '@copy-pasta/protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { FakeRedis } from '../../test/fake-redis.ts'
import {
  closed,
  nextMessage,
  ORIGIN,
  opened,
  type Relay,
  refused,
  startRelay,
  until,
} from '../../test/relay-harness.ts'
import { createRedisBus } from './redis.ts'
import { DEFAULT_MAX_BUFFERED } from './relay.ts'

let relay: Relay | undefined

afterEach(async () => {
  await relay?.stop()
  relay = undefined
  vi.restoreAllMocks()
})

const bytes = (...values: number[]) => new Uint8Array(values)

function dataToAgent(relay: Relay) {
  return relay.toAgent.flatMap((m) => (m.event === 'data' ? [[...m.data]] : []))
}

describe('upgrade checks', () => {
  it('refuses a wrong or missing Origin with 403 before upgrading', async () => {
    relay = await startRelay()
    expect(await refused(await relay.connect({ origin: 'https://evil.example' }))).toBe(403)
    expect(await refused(await relay.connect({ origin: null }))).toBe(403)
    expect(await refused(await relay.connect({ origin: `${ORIGIN}.evil.example` }))).toBe(403)
  })

  it('refuses a bad, expired or missing token with 401', async () => {
    relay = await startRelay()
    expect(await refused(await relay.connect({ protocols: ['cp.v1', 'abc.def'] }))).toBe(401)
    expect(await refused(await relay.connect({ exp: Date.now() - 1 }))).toBe(401)
    expect(await refused(await relay.connect({ protocols: ['cp.v1'] }))).toBe(401)
    expect(await refused(await relay.connect({ protocols: ['other', 'abc.def'] }))).toBe(401)
    expect(await refused(await relay.connect({ protocols: ['cp.v1', 'a', 'b'] }))).toBe(401)
  })

  it('does not touch the bus for a refused request', async () => {
    relay = await startRelay()
    await refused(await relay.connect({ origin: 'https://evil.example' }))
    await refused(await relay.connect({ protocols: ['cp.v1', 'bad'] }))
    expect(FakeRedis.hub.published).toEqual([])
  })

  it('answers the cp.v1 subprotocol, never the token', async () => {
    relay = await startRelay()
    const ws = await relay.connect()
    await opened(ws)
    expect(ws.protocol).toBe('cp.v1')
  })

  it('answers a plain HTTP request with 426', async () => {
    relay = await startRelay()
    const status = await new Promise<number>((resolve) => {
      http.get(`http://127.0.0.1:${relay?.port}/api/ws`, (res) => resolve(res.statusCode ?? 0))
    })
    expect(status).toBe(426)
  })
})

describe('bus traffic', () => {
  it('subscribes to its channel before it publishes open, with the token sub', async () => {
    relay = await startRelay()
    let subscribedAtOpen: boolean | undefined
    await createRedisBus('redis://spy', FakeRedis).subscribe(AGENT_CHANNEL, (message) => {
      if (message[0] === 0) {
        subscribedAtOpen = FakeRedis.hub.subscribers.has(
          `cp:conn:${toHex(message.subarray(1, 17))}`,
        )
      }
    })
    await opened(await relay.connect({ sub: 'pair:p1' }))
    await until(() => relay?.toAgent.length === 1)
    const [open] = relay.toAgent
    expect(open?.event).toBe('open')
    expect(open?.event === 'open' && open.sub).toBe('pair:p1')
    expect(open?.conn).toHaveLength(16)
    expect(subscribedAtOpen).toBe(true)
  })

  it('gives each socket a different random conn id', async () => {
    relay = await startRelay()
    await opened(await relay.connect())
    await opened(await relay.connect())
    await until(() => relay?.toAgent.length === 2)
    expect(relay.toAgent[0]?.conn).not.toEqual(relay.toAgent[1]?.conn)
  })

  it('publishes frames in order even when an early publish is slow', async () => {
    relay = await startRelay()
    FakeRedis.hub.publishDelay = (_channel, message) => (message[17] === 1 ? 40 : 0)
    const ws = await relay.connect()
    await opened(ws)
    for (const n of [1, 2, 3, 4]) ws.send(bytes(n))
    await until(() => relay !== undefined && dataToAgent(relay).length === 4)
    expect(dataToAgent(relay)).toEqual([[1], [2], [3], [4]])
  })

  it('passes agent data to the phone as a binary frame', async () => {
    relay = await startRelay()
    const ws = await relay.connect()
    await opened(ws)
    await until(() => relay?.toAgent.length === 1)
    const got = nextMessage(ws)
    await relay.sendToConn(relay.toAgent[0]?.conn ?? bytes(), { event: 'data', data: bytes(9, 8) })
    expect(await got).toEqual(bytes(9, 8))
  })

  it('closes the socket with 4410 when the agent closes the session', async () => {
    relay = await startRelay()
    const ws = await relay.connect()
    await opened(ws)
    await until(() => relay?.toAgent.length === 1)
    const done = closed(ws)
    await relay.sendToConn(relay.toAgent[0]?.conn ?? bytes(), { event: 'close' })
    expect(await done).toBe(4410)
  })

  it('ignores a malformed bus message', async () => {
    relay = await startRelay()
    const ws = await relay.connect()
    await opened(ws)
    await until(() => relay?.toAgent.length === 1)
    const conn = relay.toAgent[0]?.conn ?? bytes()
    await relay.agentBus.publish(connChannel(conn), bytes(7, 7))
    const got = nextMessage(ws)
    await relay.sendToConn(conn, { event: 'data', data: bytes(1) })
    expect(await got).toEqual(bytes(1))
  })

  it('does not send to a socket that is already closing', async () => {
    relay = await startRelay()
    FakeRedis.hub.publishDelay = (channel, message) =>
      channel === AGENT_CHANNEL && message[0] === 1 ? 400 : 0
    const ws = await relay.connect()
    await opened(ws)
    await until(() => relay?.toAgent.length === 1)
    const conn = relay.toAgent[0]?.conn ?? bytes()
    ws.send(bytes(1))
    ws.close()
    await closed(ws)
    expect(await relay.sendToConn(conn, { event: 'data', data: bytes(2) })).toBe(1)
    await until(() => relay?.toAgent.at(-1)?.event === 'close')
  })
})

describe('closing', () => {
  it('unsubscribes and publishes close when the phone closes', async () => {
    relay = await startRelay()
    const ws = await relay.connect()
    await opened(ws)
    await until(() => relay?.toAgent.length === 1)
    const conn = relay.toAgent[0]?.conn ?? bytes()
    ws.close()
    await until(() => relay?.toAgent.length === 2)
    expect(relay.toAgent[1]).toEqual({ event: 'close', conn })
    expect(FakeRedis.hub.subscribers.get(connChannel(conn))?.size ?? 0).toBe(0)
  })

  it('does the same when the connection is cut', async () => {
    relay = await startRelay()
    const ws = await relay.connect()
    await opened(ws)
    await until(() => relay?.toAgent.length === 1)
    ws.terminate()
    await until(() => relay?.toAgent.length === 2)
    expect(relay.toAgent[1]?.event).toBe('close')
  })

  it('publishes close after the data frames it already accepted', async () => {
    relay = await startRelay()
    FakeRedis.hub.publishDelay = (_channel, message) => (message[0] === 1 ? 30 : 0)
    const ws = await relay.connect()
    await opened(ws)
    ws.send(bytes(5))
    ws.close()
    await until(() => relay?.toAgent.length === 3)
    expect(relay.toAgent.map((m) => m.event)).toEqual(['open', 'data', 'close'])
  })

  it('closes with 4404 when no agent hears the open', async () => {
    relay = await startRelay()
    await relay.agentBus.unsubscribe(AGENT_CHANNEL)
    const ws = await relay.connect()
    await opened(ws)
    expect(await closed(ws)).toBe(4404)
    await until(
      () => FakeRedis.hub.published.filter((p) => p.channel === AGENT_CHANNEL).length === 2,
    )
  })

  it('closes with 4404 when the agent stops listening mid-session', async () => {
    relay = await startRelay()
    const ws = await relay.connect()
    await opened(ws)
    await until(() => relay?.toAgent.length === 1)
    await relay.agentBus.unsubscribe(AGENT_CHANNEL)
    const done = closed(ws)
    ws.send(bytes(1))
    expect(await done).toBe(4404)
  })

  it('closes with 4400 for a text frame', async () => {
    relay = await startRelay()
    const ws = await relay.connect()
    await opened(ws)
    const done = closed(ws)
    ws.send('hello')
    expect(await done).toBe(4400)
  })

  it('enforces the frame limit in ws itself with close 1009', async () => {
    relay = await startRelay()
    const ws = await relay.connect()
    await opened(ws)
    const done = closed(ws)
    ws.send(new Uint8Array(MAX_FRAME + 1))
    expect(await done).toBe(1009)
    expect(dataToAgent(relay)).toEqual([])
  })

  it('accepts a frame of exactly the limit', async () => {
    relay = await startRelay()
    const ws = await relay.connect()
    await opened(ws)
    ws.send(new Uint8Array(MAX_FRAME))
    await until(() => relay !== undefined && dataToAgent(relay).length === 1)
  })

  it('does not negotiate per-message deflate', async () => {
    relay = await startRelay()
    const ws = new WebSocket(`ws://127.0.0.1:${relay.port}/api/ws`, ['cp.v1', 'x'], {
      headers: { Origin: ORIGIN },
      perMessageDeflate: true,
    })
    ws.on('error', () => {})
    const offered = await new Promise<string | undefined>((resolve) =>
      ws.once('unexpected-response', (_req, res) =>
        resolve(res.headers['sec-websocket-extensions']),
      ),
    )
    expect(offered).toBeUndefined()
  })

  it('closes with 1012 shortly before the function time limit', async () => {
    relay = await startRelay({ lifetimeMs: 60 })
    const ws = await relay.connect()
    await opened(ws)
    expect(await closed(ws)).toBe(1012)
  })

  it('closes with 1011 and still cleans up when the bus fails', async () => {
    relay = await startRelay()
    const ws = await relay.connect()
    await opened(ws)
    await until(() => relay?.toAgent.length === 1)
    FakeRedis.hub.failPublish = true
    const done = closed(ws)
    ws.send(bytes(1))
    expect(await done).toBe(1011)
    FakeRedis.hub.failPublish = false
  })
})

describe('limits', () => {
  it('closes a client that sends faster than the bus accepts', async () => {
    relay = await startRelay({ maxPending: 3 })
    FakeRedis.hub.publishDelay = () => 50
    const ws = await relay.connect()
    await opened(ws)
    const done = closed(ws)
    for (let i = 0; i < 6; i++) ws.send(bytes(i))
    expect(await done).toBe(1013)
  })

  it('closes a client that does not drain what the agent sends', async () => {
    relay = await startRelay({ maxBuffered: 10 })
    const ws = await relay.connect()
    await opened(ws)
    await until(() => relay?.toAgent.length === 1)
    const done = closed(ws)
    await relay.sendToConn(relay.toAgent[0]?.conn ?? bytes(), {
      event: 'data',
      data: new Uint8Array(100),
    })
    expect(await done).toBe(1013)
  })
})

describe('redis trouble', () => {
  it('closes open sockets with 1011 when the subscriber link drops, because frames may be lost', async () => {
    relay = await startRelay()
    const first = await relay.connect()
    const second = await relay.connect()
    await Promise.all([opened(first), opened(second)])
    const done = Promise.all([closed(first), closed(second)])
    FakeRedis.instances[1]?.drop()
    expect(await done).toEqual([1011, 1011])
  })

  it('does nothing when the link drops with no sockets open', async () => {
    relay = await startRelay()
    FakeRedis.instances[1]?.drop()
    const ws = await relay.connect()
    await opened(ws)
  })
})

describe('buffer size', () => {
  it('allows 5 MiB waiting for a slow phone: three files with four chunks each, plus terminal output', () => {
    expect(DEFAULT_MAX_BUFFERED).toBe(5 * 1024 * 1024)
  })
})

describe('broken peers', () => {
  it('survives a malformed WebSocket frame', async () => {
    relay = await startRelay()
    const ws = await relay.connect()
    await opened(ws)
    const done = closed(ws)
    ;(ws as unknown as { _socket: { write(data: Buffer): void } })._socket.write(
      Buffer.from([0x8b, 0x00]),
    )
    expect(await done).toBe(1002)
    await until(() => relay?.toAgent.at(-1)?.event === 'close')
  })

  it('survives an error on a socket that has not upgraded yet', async () => {
    relay = await startRelay()
    const socket = new PassThrough()
    relay.server.emit('upgrade', { headers: {} }, socket, Buffer.alloc(0))
    expect(() => socket.emit('error', new Error('reset'))).not.toThrow()
  })
})

describe('liveness', () => {
  it('keeps a socket that answers pings and never sends pings to the bus', async () => {
    relay = await startRelay({ pingMs: 20 })
    const ws = await relay.connect()
    let pings = 0
    ws.on('ping', () => pings++)
    await opened(ws)
    await until(() => pings >= 3)
    expect(ws.readyState).toBe(WebSocket.OPEN)
    expect(relay.toAgent.map((m) => m.event)).toEqual(['open'])
  })

  it('drops a socket that missed a pong', async () => {
    relay = await startRelay({ pingMs: 20 })
    const ws = await relay.connect({ autoPong: false })
    await opened(ws)
    await closed(ws)
    await until(() => relay?.toAgent.at(-1)?.event === 'close')
  })
})

describe('secrecy', () => {
  it('writes nothing to the console', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {}),
    )
    relay = await startRelay()
    await refused(await relay.connect({ protocols: ['cp.v1', 'bad'] }))
    const ws = await relay.connect()
    await opened(ws)
    FakeRedis.hub.failPublish = true
    ws.send(bytes(1))
    await closed(ws)
    FakeRedis.hub.failPublish = false
    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
  })
})
