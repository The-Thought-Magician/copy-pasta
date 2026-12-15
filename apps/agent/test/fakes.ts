import { EventEmitter } from 'node:events'
import type { Run, RunOptions, RunResult } from '../src/run.ts'
import type { PtyLike, SpawnPty } from '../src/terminals.ts'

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

export class FakePty implements PtyLike {
  written: string[] = []
  resizes: [number, number][] = []
  kills = 0
  pauses = 0
  resumes = 0
  #data: ((data: string) => void)[] = []
  #exit: (() => void)[] = []

  onData(listener: (data: string) => void): void {
    this.#data.push(listener)
  }

  onExit(listener: () => void): void {
    this.#exit.push(listener)
  }

  write(data: string): void {
    this.written.push(data)
  }

  resize(cols: number, rows: number): void {
    this.resizes.push([cols, rows])
  }

  kill(): void {
    this.kills += 1
  }

  pause(): void {
    this.pauses += 1
  }

  resume(): void {
    this.resumes += 1
  }

  emitData(data: string): void {
    for (const listener of this.#data) listener(data)
  }

  emitExit(): void {
    for (const listener of this.#exit) listener()
  }
}

export class FakeSpawn {
  spawned: { file: string; args: string[]; options: Parameters<SpawnPty>[2]; pty: FakePty }[] = []

  spawn: SpawnPty = (file, args, options) => {
    const pty = new FakePty()
    this.spawned.push({ file, args, options, pty })
    return pty
  }
}
