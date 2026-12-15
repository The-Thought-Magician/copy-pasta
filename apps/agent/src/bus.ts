import {
  AGENT_CHANNEL,
  connChannel,
  decodeToAgent,
  encodeToConn,
  type ToAgent,
  type ToConn,
} from '@copy-pasta/protocol'
import { errorCode, type Logger } from './log.ts'
import type { Timers } from './timers.ts'

export type RedisLike = {
  status: string
  on(event: 'ready' | 'close', listener: () => void): unknown
  on(event: 'error', listener: (error: unknown) => void): unknown
  on(event: 'messageBuffer', listener: (channel: Buffer, message: Buffer) => void): unknown
  subscribe(channel: string): Promise<unknown>
  publish(channel: string, message: Buffer): Promise<number>
  ping(): Promise<unknown>
  quit(): Promise<unknown>
  disconnect(reconnect?: boolean): void
}

export type Bus = {
  start(): void
  send(conn: Uint8Array, message: ToConn): Promise<void>
  connected(): boolean
  stop(): Promise<void>
}

type BusDeps = {
  timers: Timers
  createRedis(role: 'sub' | 'pub'): RedisLike
  log: Logger
  onMessage(message: ToAgent): void
  onDrop(): void
}

const PING_EVERY_MS = 20_000
const PING_WITHIN_MS = 5_000
const LATE_MS = 15_000

export function retryDelay(attempt: number): number {
  return Math.min(attempt * 200, 5000)
}

export function createBus({ createRedis, timers, log, onMessage, onDrop }: BusDeps): Bus {
  const subscriber = createRedis('sub')
  const publisher = createRedis('pub')
  let subscribed = false
  let stopped = false
  const checks = new Set<() => void>()

  function replace(role: 'sub' | 'pub', redis: RedisLike): void {
    log('bus.dead', { role })
    redis.disconnect(true)
  }

  function withinDeadline(redis: RedisLike): Promise<void> {
    return new Promise((resolve, reject) => {
      const cancel = timers.after(PING_WITHIN_MS, () => reject(new Error('no answer')))
      redis.ping().then(
        () => {
          cancel()
          resolve()
        },
        (error: unknown) => {
          cancel()
          reject(error)
        },
      )
    })
  }

  async function probe(role: 'sub' | 'pub', redis: RedisLike): Promise<void> {
    try {
      await withinDeadline(redis)
    } catch {
      if (!stopped) replace(role, redis)
    }
  }

  function schedule(planned: number): void {
    const cancel = timers.after(PING_EVERY_MS, () => {
      checks.delete(cancel)
      const late = timers.now() - planned > PING_EVERY_MS + LATE_MS
      schedule(timers.now() + PING_EVERY_MS)
      if (late) {
        log('bus.woke')
        subscriber.disconnect(true)
        publisher.disconnect(true)
        return
      }
      void probe('sub', subscriber)
      void probe('pub', publisher)
    })
    checks.add(cancel)
  }

  async function subscribe(): Promise<void> {
    try {
      await subscriber.subscribe(AGENT_CHANNEL)
      subscribed = true
    } catch (error) {
      log('bus.subscribe_failed', { code: errorCode(error) })
      subscriber.disconnect(true)
    }
  }

  function receive(channel: Buffer, payload: Buffer): void {
    if (channel.toString() !== AGENT_CHANNEL) return
    let message: ToAgent
    try {
      message = decodeToAgent(payload)
    } catch (error) {
      log('bus.invalid', { code: errorCode(error) })
      return
    }
    try {
      onMessage(message)
    } catch (error) {
      log('bus.handler_failed', { code: errorCode(error) })
    }
  }

  return {
    start() {
      schedule(timers.now() + PING_EVERY_MS)
      subscriber.on('ready', subscribe)
      // ioredis connects when it is created, and the agent starts the bus later, so 'ready' may be over already.
      if (subscriber.status === 'ready') void subscribe()
      subscriber.on('messageBuffer', receive)
      subscriber.on('close', () => {
        subscribed = false
        if (!stopped) onDrop()
      })
      subscriber.on('error', (error: unknown) =>
        log('bus.error', { role: 'sub', code: errorCode(error) }),
      )
      publisher.on('error', (error: unknown) =>
        log('bus.error', { role: 'pub', code: errorCode(error) }),
      )
    },
    async send(conn, message) {
      await publisher.publish(connChannel(conn), Buffer.from(encodeToConn(message)))
    },
    connected: () => subscribed,
    async stop() {
      stopped = true
      for (const cancel of checks) cancel()
      await Promise.all(
        [subscriber, publisher].map((redis) => redis.quit().catch(() => redis.disconnect())),
      )
    },
  }
}
