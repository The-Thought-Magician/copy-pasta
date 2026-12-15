import {
  AGENT_CHANNEL,
  connChannel,
  decodeToAgent,
  encodeToConn,
  type ToAgent,
  type ToConn,
} from '@copy-pasta/protocol'
import { errorCode, type Logger } from './log.ts'

export type RedisLike = {
  on(event: 'ready' | 'close', listener: () => void): unknown
  on(event: 'error', listener: (error: unknown) => void): unknown
  on(event: 'messageBuffer', listener: (channel: Buffer, message: Buffer) => void): unknown
  subscribe(channel: string): Promise<unknown>
  publish(channel: string, message: Buffer): Promise<number>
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
  createRedis(role: 'sub' | 'pub'): RedisLike
  log: Logger
  onMessage(message: ToAgent): void
  onDrop(): void
}

export function createBus({ createRedis, log, onMessage, onDrop }: BusDeps): Bus {
  const subscriber = createRedis('sub')
  const publisher = createRedis('pub')
  let subscribed = false
  let stopped = false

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
      subscriber.on('ready', subscribe)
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
      await Promise.all(
        [subscriber, publisher].map((redis) => redis.quit().catch(() => redis.disconnect())),
      )
    },
  }
}
