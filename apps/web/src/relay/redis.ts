export type Bus = {
  publish(channel: string, message: Uint8Array): Promise<number>
  subscribe(channel: string, handler: (message: Uint8Array) => void): Promise<void>
  unsubscribe(channel: string): Promise<void>
}

type RedisClient = {
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'messageBuffer', listener: (channel: Buffer, message: Buffer) => void): unknown
  publish(channel: string, message: Buffer): Promise<number>
  subscribe(channel: string): Promise<unknown>
  unsubscribe(channel: string): Promise<unknown>
}

export type RedisConstructor = new (url: string, options: { lazyConnect: true }) => RedisClient

export function createRedisBus(url: string, Redis: RedisConstructor): Bus {
  const pub = new Redis(url, { lazyConnect: true })
  const sub = new Redis(url, { lazyConnect: true })
  const handlers = new Map<string, (message: Uint8Array) => void>()
  // ioredis emits connection errors here; without a listener Node would throw them.
  pub.on('error', () => {})
  sub.on('error', () => {})
  sub.on('messageBuffer', (channel, message) => {
    handlers.get(channel.toString())?.(new Uint8Array(message))
  })
  return {
    publish: (channel, message) => pub.publish(channel, Buffer.from(message)),
    async subscribe(channel, handler) {
      handlers.set(channel, handler)
      await sub.subscribe(channel)
    },
    async unsubscribe(channel) {
      handlers.delete(channel)
      await sub.unsubscribe(channel)
    },
  }
}
