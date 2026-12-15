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

export class FakeTimers {
  time = 1_700_000_000_000
  #pending: { at: number; fn: () => void; id: number }[] = []
  #next = 0

  now = (): number => this.time

  after = (ms: number, fn: () => void): (() => void) => {
    const id = this.#next++
    this.#pending.push({ at: this.time + ms, fn, id })
    return () => {
      this.#pending = this.#pending.filter((timer) => timer.id !== id)
    }
  }

  get pending(): number {
    return this.#pending.length
  }

  advance(ms: number): void {
    const target = this.time + ms
    for (;;) {
      const due = this.#pending
        .filter((timer) => timer.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (!due) break
      this.#pending = this.#pending.filter((timer) => timer !== due)
      this.time = Math.max(this.time, due.at)
      due.fn()
    }
    this.time = target
  }
}

import type { Run, RunOptions, RunResult } from '../src/run.ts'

export type RunCall = { file: string; args: readonly string[]; options: RunOptions }

export class FakeRun {
  calls: RunCall[] = []
  results: (RunResult | Error)[] = []
  fallback: RunResult = { code: 0, stdout: '', stderr: '' }

  run: Run = async (file, args, options = {}) => {
    this.calls.push({ file, args, options })
    const next = this.results.shift() ?? this.fallback
    if (next instanceof Error) throw next
    return next
  }
}
