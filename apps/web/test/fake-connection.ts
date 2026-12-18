import type { AgentMessage, Assertion, FileChunk, PhoneMessage } from '@copy-pasta/protocol'
import type { Connection, Snapshot } from '../src/net/connection.ts'
import { assertion } from './fixtures.ts'

type Waiting = {
  message: PhoneMessage
  resolve(message: AgentMessage): void
  reject(error: Error): void
}

export class FakeConnection implements Connection {
  snapshot: Snapshot = {
    status: 'connected',
    host: 'LAPTOP',
    terms: [],
    epoch: 1,
    unlocking: false,
    problem: undefined,
    system: undefined,
    features: undefined,
  }
  listeners = new Set<() => void>()
  messageListeners = new Set<(message: AgentMessage | FileChunk) => void>()
  sent: (PhoneMessage | FileChunk)[] = []
  waiting: Waiting[] = []
  unlocks = 0
  locks = 0
  sendResult = true
  asserted: Uint8Array[] = []
  assertFailure: Error | undefined

  starts = 0

  start(): void {
    this.starts += 1
  }
  stop(): void {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): Snapshot => this.snapshot

  set(change: Partial<Snapshot>): void {
    this.snapshot = { ...this.snapshot, ...change }
    for (const listener of [...this.listeners]) listener()
  }

  onMessage(listener: (message: AgentMessage | FileChunk) => void): () => void {
    this.messageListeners.add(listener)
    return () => {
      this.messageListeners.delete(listener)
    }
  }

  emit(message: AgentMessage | FileChunk): void {
    for (const listener of [...this.messageListeners]) listener(message)
  }

  async unlock(): Promise<void> {
    this.unlocks += 1
  }

  async assert(challenge: Uint8Array): Promise<Assertion> {
    this.asserted.push(challenge)
    if (this.assertFailure) throw this.assertFailure
    return assertion
  }

  lock(): void {
    this.locks += 1
  }

  send(message: PhoneMessage | FileChunk): boolean {
    this.sent.push(message)
    return this.sendResult
  }

  request(build: (re: string) => Extract<PhoneMessage, { re: string }>): Promise<AgentMessage> {
    const message = build(`r${this.waiting.length + 1}`)
    return new Promise((resolve, reject) => {
      this.waiting.push({ message, resolve, reject })
    })
  }

  get last(): Waiting {
    const entry = this.waiting.at(-1)
    if (!entry) throw new Error('no request')
    return entry
  }
}
