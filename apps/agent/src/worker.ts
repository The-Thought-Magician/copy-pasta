import { spawn } from 'node:child_process'
import { DesktopError } from './desktop.ts'
import type { Timers } from './timers.ts'

// The long-lived Windows worker (see worker-source.ts) as the agent sees it: one JSON request per line on
// its stdin, one JSON reply per line on its stdout, one request at a time. It starts on the first request,
// quits after IDLE_MS without one, and quits by itself when the agent is gone, because its stdin closes.
export const IDLE_MS = 5 * 60_000
// A picture of at most 700,000 bytes is about 934,000 characters of base64.
const MAX_LINE = 1_500_000
const DEFAULT_CALL_MS = 15_000
const RETRY_MS = 5 * 60_000

export type Child = {
  send(line: string): void
  // Closes its stdin, which ends the worker; or ends it at once.
  stop(): void
  kill(): void
}
export type Spawn = (exe: string, on: { line(text: string): void; exit(): void }) => Child

// Splits the output into lines and drops any line that grows past the limit.
export function lineReader(emit: (text: string) => void): (chunk: Buffer) => void {
  let rest = ''
  let tooLong = false
  return (chunk) => {
    const parts = chunk.toString('utf8').split('\n')
    for (const [index, part] of parts.entries()) {
      const last = index === parts.length - 1
      if (!tooLong) rest += part
      if (rest.length > MAX_LINE) {
        rest = ''
        tooLong = true
      }
      if (last) continue
      if (!tooLong) emit(rest.replace(/\r$/, ''))
      rest = ''
      tooLong = false
    }
  }
}

// Standard error is ignored: nobody reads it, and a full pipe would stop the worker.
export const makeSpawn =
  (cwd: string, args: readonly string[] = []): Spawn =>
  (exe, on) => {
    const child = spawn(exe, args, { cwd, stdio: ['pipe', 'pipe', 'ignore'] })
    child.stdout.on('data', lineReader(on.line))
    child.stdin.on('error', on.exit)
    child.on('error', on.exit)
    child.on('close', on.exit)
    return {
      send: (line) => void child.stdin.write(`${line}\n`),
      stop: () => void child.stdin.end(),
      kill: () => void child.kill('SIGKILL'),
    }
  }

export const spawnWorker = makeSpawn('/mnt/c')

export type Worker = {
  // The parsed reply, or undefined when no worker can be started here, so the caller can fall back.
  call(request: object, timeoutMs?: number): Promise<unknown>
  close(): void
}

type Pending = { resolve(value: unknown): void; reject(error: Error): void; cancel(): void }

export type WorkerDeps = {
  // The path of the worker program, built if needed; undefined when it cannot be.
  install(): Promise<string | undefined>
  spawn: Spawn
  timers: Timers
}

export function createWorker({ install, spawn: start, timers }: WorkerDeps): Worker {
  let child: Child | undefined
  let pending: Pending | undefined
  let cancelIdle: (() => void) | undefined
  let failedAt: number | undefined
  let tail: Promise<unknown> = Promise.resolve()

  function reply(text: string): void {
    const waiting = pending
    pending = undefined
    if (!waiting) return
    waiting.cancel()
    try {
      waiting.resolve(JSON.parse(text))
    } catch {
      waiting.reject(new DesktopError('failed'))
    }
  }

  function gone(mine: Child): void {
    if (child !== mine) return
    child = undefined
    const waiting = pending
    pending = undefined
    waiting?.cancel()
    waiting?.reject(new DesktopError('failed'))
  }

  async function running(): Promise<Child | undefined> {
    if (child) return child
    if (failedAt !== undefined && timers.now() - failedAt < RETRY_MS) return undefined
    const exe = await install()
    if (exe) {
      try {
        const made: Child = start(exe, { line: reply, exit: () => gone(made) })
        child = made
        failedAt = undefined
        return made
      } catch {
        // The program would not start: fall through to remembering that.
      }
    }
    failedAt = timers.now()
    return undefined
  }

  function once(request: object, timeoutMs: number): Promise<unknown> {
    return running().then((current) => {
      if (!current) return undefined
      cancelIdle?.()
      return new Promise<unknown>((resolve, reject) => {
        const cancel = timers.after(timeoutMs, () => {
          pending = undefined
          child = undefined
          current.kill()
          reject(new DesktopError('failed'))
        })
        pending = { resolve, reject, cancel }
        current.send(JSON.stringify(request))
      }).finally(() => {
        cancelIdle?.()
        cancelIdle = timers.after(IDLE_MS, close)
      })
    })
  }

  function close(): void {
    cancelIdle?.()
    cancelIdle = undefined
    const old = child
    child = undefined
    old?.stop()
  }

  return {
    call(request, timeoutMs = DEFAULT_CALL_MS) {
      const next = tail.then(() => once(request, timeoutMs))
      tail = next.catch(() => undefined)
      return next
    },
    close,
  }
}
