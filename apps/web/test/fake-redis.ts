export type Message = Uint8Array

export class Hub {
  subscribers = new Map<string, Set<FakeRedis>>()
  published: { channel: string; message: Uint8Array }[] = []
  failPublish = false
  publishDelay: ((channel: string, message: Uint8Array) => number) | undefined
}

type Listener = (channel: Buffer, message: Buffer) => void

export class FakeRedis {
  static hub = new Hub()
  static instances: FakeRedis[] = []
  listeners: Listener[] = []
  errorListeners: ((error: Error) => void)[] = []
  closeListeners: (() => void)[] = []
  pings = 0
  failPing = false
  subscribed = new Set<string>()
  readonly hub = FakeRedis.hub
  readonly url: string
  readonly options: { lazyConnect?: boolean; socketTimeout?: number; commandTimeout?: number }
  constructor(url: string, options: FakeRedis['options'] = {}) {
    this.url = url
    this.options = options
    FakeRedis.instances.push(this)
  }

  on(event: string, listener: never): this {
    if (event === 'messageBuffer') this.listeners.push(listener)
    if (event === 'error') this.errorListeners.push(listener)
    if (event === 'close') this.closeListeners.push(listener)
    return this
  }

  async ping(): Promise<string> {
    this.pings += 1
    if (this.failPing) throw new Error('Socket timeout')
    return 'PONG'
  }

  // What ioredis does when the link goes away.
  drop(): void {
    for (const listener of this.closeListeners) listener()
  }

  async publish(channel: string, message: Buffer): Promise<number> {
    const hub = this.hub
    const delay = hub.publishDelay?.(channel, new Uint8Array(message)) ?? 0
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
    if (hub.failPublish) throw new Error('redis down')
    hub.published.push({ channel, message: new Uint8Array(message) })
    const targets = hub.subscribers.get(channel) ?? new Set()
    for (const target of targets) {
      for (const listener of target.listeners) {
        listener(Buffer.from(channel), Buffer.from(message))
      }
    }
    return targets.size
  }

  async subscribe(channel: string): Promise<number> {
    const set = this.hub.subscribers.get(channel) ?? new Set()
    set.add(this)
    this.hub.subscribers.set(channel, set)
    this.subscribed.add(channel)
    return this.subscribed.size
  }

  async unsubscribe(channel: string): Promise<number> {
    this.hub.subscribers.get(channel)?.delete(this)
    this.subscribed.delete(channel)
    return this.subscribed.size
  }

  static reset(): void {
    FakeRedis.hub = new Hub()
    FakeRedis.instances = []
  }
}
