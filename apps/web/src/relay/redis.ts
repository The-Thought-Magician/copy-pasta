export type Bus = {
  // Called when the subscriber link drops: messages sent meanwhile are gone for good.
  onLost(listener: () => void): void
  publish(channel: string, message: Uint8Array): Promise<number>
  subscribe(channel: string, handler: (message: Uint8Array) => void): Promise<void>
  unsubscribe(channel: string): Promise<void>
}

type RedisClient = {
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'close', listener: () => void): unknown
  on(event: 'messageBuffer', listener: (channel: Buffer, message: Buffer) => void): unknown
  publish(channel: string, message: Buffer): Promise<number>
  ping(): Promise<unknown>
  subscribe(channel: string): Promise<unknown>
  unsubscribe(channel: string): Promise<unknown>
}

export type RedisOptions = { lazyConnect: true; socketTimeout: number; commandTimeout: number }

export type RedisConstructor = new (url: string, options: RedisOptions) => RedisClient

// Vercel can freeze an instance without Redis noticing, so a dead link shows up as a command that never answers.
// ioredis only waits for data while a command is outstanding, so a quiet subscriber is pinged to give it one.
const DEAD_LINK_MS = 5000
const PING_MS = 4000
const OPTIONS: RedisOptions = {
  lazyConnect: true,
  socketTimeout: DEAD_LINK_MS,
  commandTimeout: DEAD_LINK_MS,
}

export function createRedisBus(url: string, Redis: RedisConstructor): Bus {
  const pub = new Redis(url, OPTIONS)
  const sub = new Redis(url, OPTIONS)
  const handlers = new Map<string, (message: Uint8Array) => void>()
  // ioredis emits connection errors here; without a listener Node would throw them.
  pub.on('error', () => {})
  sub.on('error', () => {})
  sub.on('messageBuffer', (channel, message) => {
    handlers.get(channel.toString())?.(new Uint8Array(message))
  })
  const lost = new Set<() => void>()
  sub.on('close', () => {
    for (const listener of lost) listener()
  })
  setInterval(() => {
    sub.ping().catch(() => {})
  }, PING_MS).unref()
  return {
    onLost: (listener) => {
      lost.add(listener)
    },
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
