import { EventEmitter } from 'node:events'
import type { Run, RunOptions, RunResult } from '../src/run.ts'
import type { PtyLike, SpawnPty } from '../src/terminals.ts'

export class FakeRedis extends EventEmitter {
  status = 'connecting'
  subscribed: string[] = []
  published: { channel: string; message: Buffer }[] = []
  disconnects: (boolean | undefined)[] = []
  quits = 0
  subscribeResult: Promise<unknown> | undefined
  publishResults: Promise<number>[] = []
  quitResult: Promise<unknown> = Promise.resolve('OK')
  pings = 0
  pingResults: Promise<unknown>[] = []

  ping(): Promise<unknown> {
    this.pings += 1
    return this.pingResults.shift() ?? Promise.resolve('PONG')
  }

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

import type { Attachment, Shell, Terminals, TermSink } from '../src/terminals.ts'

export class FakeAttachment implements Attachment {
  written: string[] = []
  resizes: [number, number][] = []
  detaches = 0

  write(data: string): void {
    this.written.push(data)
  }

  resize(cols: number, rows: number): void {
    this.resizes.push([cols, rows])
  }

  detach(): void {
    this.detaches += 1
  }
}

export class FakeTerminals implements Terminals {
  terms: { id: string; shell: Shell }[] = []
  attachments: FakeAttachment[] = []
  sinks: TermSink[] = []
  calls: string[] = []
  failure: Error | undefined
  gate: Promise<void> | undefined
  nextId = 'AAAAAAAAAAAAAAAAAAAAAA'
  text = 'one\ntwo'
  lineText = 'a whole line'

  async load(): Promise<void> {
    this.calls.push('load')
  }

  list(): { id: string; shell: Shell }[] {
    return this.terms.map((term) => ({ ...term }))
  }

  openers = new Map<string, string>()

  owners(): { id: string; owner: string | undefined }[] {
    return this.terms.map((term) => ({ id: term.id, owner: this.openers.get(term.id) }))
  }

  async open(shell: Shell, cols: number, rows: number, sink: TermSink, owner?: string) {
    this.calls.push(`open ${shell} ${cols}x${rows}`)
    if (owner !== undefined) this.openers.set(this.nextId, owner)
    await this.gate
    if (this.failure) throw this.failure
    const attachment = new FakeAttachment()
    this.attachments.push(attachment)
    this.sinks.push(sink)
    this.terms.push({ id: this.nextId, shell })
    return { id: this.nextId, attachment }
  }

  async attach(id: string, cols: number, rows: number, sink: TermSink): Promise<Attachment> {
    this.calls.push(`attach ${id} ${cols}x${rows}`)
    await this.gate
    if (this.failure) throw this.failure
    const attachment = new FakeAttachment()
    this.attachments.push(attachment)
    this.sinks.push(sink)
    return attachment
  }

  async read(id: string): Promise<string> {
    this.calls.push(`read ${id}`)
    await this.gate
    if (this.failure) throw this.failure
    return this.text
  }

  async line(id: string, row: number): Promise<string> {
    this.calls.push(`line ${id} ${row}`)
    await this.gate
    if (this.failure) throw this.failure
    return this.lineText
  }

  panes = new Map<string, string>()

  async paneSession(pane: string): Promise<string | undefined> {
    return this.panes.get(pane)
  }

  async kill(id: string): Promise<void> {
    this.calls.push(`kill ${id}`)
    if (this.failure) throw this.failure
    this.terms = this.terms.filter((term) => term.id !== id)
  }
}
