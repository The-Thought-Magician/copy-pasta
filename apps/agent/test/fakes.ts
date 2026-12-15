import { EventEmitter } from 'node:events'

export class FakeRedis extends EventEmitter {
  subscribed: string[] = []
  published: { channel: string; message: Buffer }[] = []
  disconnects: (boolean | undefined)[] = []
  quits = 0
  subscribeResult: Promise<unknown> | undefined
  publishResults: Promise<number>[] = []
  quitResult: Promise<unknown> = Promise.resolve('OK')

  subscribe(channel: string): Promise<unknown> {
    this.subscribed.push(channel)
    return this.subscribeResult ?? Promise.resolve(1)
  }

  publish(channel: string, message: Buffer): Promise<number> {
    this.published.push({ channel, message })
    return this.publishResults.shift() ?? Promise.resolve(1)
  }

  quit(): Promise<unknown> {
    this.quits += 1
    return this.quitResult
  }

  disconnect(reconnect?: boolean): void {
    this.disconnects.push(reconnect)
  }
}
