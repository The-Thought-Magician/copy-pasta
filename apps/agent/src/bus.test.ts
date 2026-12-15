import {
  AGENT_CHANNEL,
  connChannel,
  decodeToConn,
  encodeToAgent,
  toHex,
} from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { FakeRedis, FakeTimers } from '../test/fakes.ts'
import { createBus, retryDelay } from './bus.ts'
import { makeLogger } from './log.ts'

const conn = new Uint8Array(16).fill(7)

function setup() {
  const sub = new FakeRedis()
  const pub = new FakeRedis()
  const lines: string[] = []
  const received: unknown[] = []
  let drops = 0
  const timers = new FakeTimers()
  const bus = createBus({
    timers,
    createRedis: (role) => (role === 'sub' ? sub : pub),
    log: makeLogger((line) => lines.push(line)),
    onMessage: (message) => received.push(message),
    onDrop: () => {
      drops += 1
    },
  })
  return { sub, pub, lines, received, bus, timers, drops: () => drops }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

describe('bus subscription', () => {
  it('subscribes to cp:agent when the connection is ready, and again after each reconnect', async () => {
    const { sub, bus } = setup()
    bus.start()
    expect(sub.subscribed).toEqual([])
    sub.emit('ready')
    await tick()
    expect(sub.subscribed).toEqual([AGENT_CHANNEL])
    expect(bus.connected()).toBe(true)
    sub.emit('close')
    expect(bus.connected()).toBe(false)
    sub.emit('ready')
    await tick()
    expect(sub.subscribed).toEqual([AGENT_CHANNEL, AGENT_CHANNEL])
    expect(bus.connected()).toBe(true)
  })

  it('subscribes at start when the connection became ready before start was called', async () => {
    const { sub, bus } = setup()
    sub.status = 'ready'
    bus.start()
    await tick()
    expect(sub.subscribed).toEqual([AGENT_CHANNEL])
    expect(bus.connected()).toBe(true)
  })

  it('calls onDrop whenever the subscriber connection closes', async () => {
    const { sub, bus, drops } = setup()
    bus.start()
    sub.emit('ready')
    await tick()
    sub.emit('close')
    sub.emit('close')
    expect(drops()).toBe(2)
  })

  it('reconnects when subscribing fails and logs only the code', async () => {
    const { sub, bus, lines } = setup()
    sub.subscribeResult = Promise.reject(
      Object.assign(new Error('NOAUTH redis://user:pw@host'), { code: 'NOAUTH' }),
    )
    bus.start()
    sub.emit('ready')
    await tick()
    expect(sub.disconnects).toEqual([true])
    expect(bus.connected()).toBe(false)
    expect(lines).toEqual(['bus.subscribe_failed code=NOAUTH'])
  })

  it('logs connection errors by code, never the message', () => {
    const { sub, pub, bus, lines } = setup()
    bus.start()
    sub.emit(
      'error',
      Object.assign(new Error('connect redis://:secret@h'), { code: 'ECONNREFUSED' }),
    )
    pub.emit('error', new TypeError('secret'))
    expect(lines).toEqual([
      'bus.error role=sub code=ECONNREFUSED',
      'bus.error role=pub code=TypeError',
    ])
  })
})

describe('bus input', () => {
  it('decodes open, data and close messages from cp:agent', () => {
    const { sub, bus, received } = setup()
    bus.start()
    const messages = [
      { event: 'open' as const, conn, sub: 'device:abc' },
      { event: 'data' as const, conn, data: new Uint8Array([1, 2, 3]) },
      { event: 'close' as const, conn },
    ]
    for (const message of messages) {
      sub.emit('messageBuffer', Buffer.from(AGENT_CHANNEL), Buffer.from(encodeToAgent(message)))
    }
    expect(received).toEqual(messages)
  })

  it('ignores other channels', () => {
    const { sub, bus, received } = setup()
    bus.start()
    const body = Buffer.from(encodeToAgent({ event: 'close', conn }))
    sub.emit('messageBuffer', Buffer.from('cp:other'), body)
    expect(received).toEqual([])
  })

  it('drops a malformed bus message and logs it', () => {
    const { sub, bus, received, lines } = setup()
    bus.start()
    sub.emit('messageBuffer', Buffer.from(AGENT_CHANNEL), Buffer.from([9, 9]))
    expect(received).toEqual([])
    expect(lines).toEqual(['bus.invalid code=ProtocolError'])
  })

  it('survives a handler that throws', () => {
    const sub = new FakeRedis()
    const lines: string[] = []
    const bus = createBus({
      createRedis: () => sub,
      timers: new FakeTimers(),
      log: makeLogger((line) => lines.push(line)),
      onMessage: () => {
        throw new Error('boom')
      },
      onDrop: () => undefined,
    })
    bus.start()
    sub.emit(
      'messageBuffer',
      Buffer.from(AGENT_CHANNEL),
      Buffer.from(encodeToAgent({ event: 'close', conn })),
    )
    expect(lines).toEqual(['bus.handler_failed code=Error'])
  })
})

describe('bus output', () => {
  it('publishes binary messages to the connection channel, in call order', async () => {
    const { pub, bus } = setup()
    bus.start()
    let release: (count: number) => void = () => undefined
    pub.publishResults.push(new Promise((resolve) => (release = resolve)))
    const first = bus.send(conn, { event: 'data', data: new Uint8Array([0, 255, 128]) })
    const second = bus.send(conn, { event: 'close' })
    expect(pub.published.map((p) => p.channel)).toEqual([connChannel(conn), connChannel(conn)])
    expect(pub.published[0]?.channel).toBe(`cp:conn:${toHex(conn)}`)
    expect(decodeToConn(pub.published[0]?.message ?? new Uint8Array())).toEqual({
      event: 'data',
      data: new Uint8Array([0, 255, 128]),
    })
    expect(decodeToConn(pub.published[1]?.message ?? new Uint8Array())).toEqual({ event: 'close' })
    release(1)
    await Promise.all([first, second])
  })

  it('rejects when the publish fails', async () => {
    const { pub, bus } = setup()
    bus.start()
    pub.publishResults.push(Promise.reject(new Error("Stream isn't writeable")))
    await expect(bus.send(conn, { event: 'close' })).rejects.toThrow('writeable')
  })

  it('rejects data that is too large before publishing', async () => {
    const { pub, bus } = setup()
    bus.start()
    await expect(
      bus.send(conn, { event: 'data', data: new Uint8Array(300 * 1024 + 1) }),
    ).rejects.toThrow('data too large')
    expect(pub.published).toEqual([])
  })
})

describe('bus stop', () => {
  it('quits both connections', async () => {
    const { sub, pub, bus } = setup()
    bus.start()
    await bus.stop()
    expect([sub.quits, pub.quits]).toEqual([1, 1])
    expect(sub.disconnects).toEqual([])
  })

  it('disconnects a connection that will not quit', async () => {
    const { sub, pub, bus } = setup()
    bus.start()
    sub.quitResult = Promise.reject(new Error('closed'))
    await bus.stop()
    expect(sub.disconnects).toEqual([undefined])
    expect(pub.disconnects).toEqual([])
  })

  it('does not call onDrop for the close it causes', async () => {
    const { sub, bus, drops } = setup()
    bus.start()
    sub.emit('ready')
    await tick()
    await bus.stop()
    sub.emit('close')
    expect(drops()).toBe(0)
  })
})

const never = () => new Promise<never>(() => undefined)

describe('bus health', () => {
  it('pings both connections every 20 seconds', async () => {
    const { sub, pub, bus, timers } = setup()
    bus.start()
    timers.advance(19_999)
    expect([sub.pings, pub.pings]).toEqual([0, 0])
    timers.advance(1)
    await tick()
    expect([sub.pings, pub.pings]).toEqual([1, 1])
    timers.advance(20_000)
    await tick()
    expect([sub.pings, pub.pings]).toEqual([2, 2])
    expect(sub.disconnects).toEqual([])
    expect(pub.disconnects).toEqual([])
  })

  it('replaces a subscriber that does not answer within 5 seconds', async () => {
    const { sub, pub, bus, timers, lines } = setup()
    bus.start()
    sub.pingResults.push(never())
    timers.advance(20_000)
    await tick()
    timers.advance(4_999)
    await tick()
    expect(sub.disconnects).toEqual([])
    timers.advance(1)
    await tick()
    expect(sub.disconnects).toEqual([true])
    expect(pub.disconnects).toEqual([])
    expect(lines).toContain('bus.dead role=sub')
  })

  it('replaces a publisher that does not answer', async () => {
    const { pub, bus, timers, lines } = setup()
    bus.start()
    pub.pingResults.push(never())
    timers.advance(20_000)
    await tick()
    timers.advance(5_000)
    await tick()
    expect(pub.disconnects).toEqual([true])
    expect(lines).toContain('bus.dead role=pub')
  })

  it('replaces a connection whose ping fails', async () => {
    const { sub, bus, timers } = setup()
    bus.start()
    sub.pingResults.push(Promise.reject(new Error('Connection is closed.')))
    timers.advance(20_000)
    await tick()
    expect(sub.disconnects).toEqual([true])
  })

  it('does not replace a connection that answers late but in time', async () => {
    const { sub, bus, timers } = setup()
    bus.start()
    let answer: (value: string) => void = () => undefined
    sub.pingResults.push(new Promise((resolve) => (answer = resolve)))
    timers.advance(20_000)
    await tick()
    timers.advance(4_000)
    answer('PONG')
    await tick()
    timers.advance(2_000)
    await tick()
    expect(sub.disconnects).toEqual([])
  })

  it('reconnects both at once when a tick arrives far later than planned', async () => {
    const { sub, pub, bus, timers, lines } = setup()
    bus.start()
    timers.time += 3 * 60 * 60_000
    timers.advance(1)
    await tick()
    expect(sub.disconnects).toEqual([true])
    expect(pub.disconnects).toEqual([true])
    expect(lines).toContain('bus.woke')
    expect([sub.pings, pub.pings]).toEqual([0, 0])
  })

  it('keeps checking after a reconnect', async () => {
    const { sub, bus, timers } = setup()
    bus.start()
    timers.time += 60_000
    timers.advance(1)
    await tick()
    timers.advance(20_000)
    await tick()
    expect(sub.pings).toBe(1)
  })

  it('stops checking when the bus stops', async () => {
    const { sub, bus, timers } = setup()
    bus.start()
    await bus.stop()
    timers.advance(60_000)
    await tick()
    expect(sub.pings).toBe(0)
    expect(timers.pending).toBe(0)
  })

  it('does not disconnect a connection that answered after the bus stopped', async () => {
    const { sub, bus, timers } = setup()
    bus.start()
    sub.pingResults.push(never())
    timers.advance(20_000)
    await tick()
    await bus.stop()
    timers.advance(10_000)
    await tick()
    expect(sub.disconnects).toEqual([])
  })
})

describe('retryDelay', () => {
  it('backs off and stays capped, so reconnecting never gives up', () => {
    expect([1, 2, 3, 10, 100, 100_000].map(retryDelay)).toEqual([200, 400, 600, 2000, 5000, 5000])
  })
})
