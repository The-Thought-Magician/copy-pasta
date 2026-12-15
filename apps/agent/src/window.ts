import type { Timers } from './timers.ts'

export const IDLE_MS = 15 * 60_000
export const MAX_MS = 12 * 60 * 60_000

class Entry {
  start: number
  last: number
  cancel: () => void

  constructor(now: number, arm: (entry: Entry) => () => void) {
    this.start = now
    this.last = now
    this.cancel = arm(this)
  }
}

export type Windows = {
  unlock(id: string): void
  touch(id: string): void
  isOpen(id: string): boolean
  lock(id: string): void
}

type WindowDeps = { timers: Timers; onEnd(id: string): void }

export function createWindows({ timers, onEnd }: WindowDeps): Windows {
  const open = new Map<string, Entry>()

  function deadline(entry: Entry): number {
    return Math.min(entry.last + IDLE_MS, entry.start + MAX_MS)
  }

  function end(id: string, entry: Entry): void {
    entry.cancel()
    open.delete(id)
    onEnd(id)
  }

  function schedule(id: string, entry: Entry, delay: number): () => void {
    return timers.after(delay, () => {
      const left = deadline(entry) - timers.now()
      if (left <= 0) end(id, entry)
      else entry.cancel = schedule(id, entry, left)
    })
  }

  function live(id: string): Entry | undefined {
    const entry = open.get(id)
    if (entry && timers.now() >= deadline(entry)) {
      end(id, entry)
      return undefined
    }
    return entry
  }

  return {
    unlock(id) {
      open.get(id)?.cancel()
      open.set(id, new Entry(timers.now(), (entry) => schedule(id, entry, IDLE_MS)))
    },
    touch(id) {
      const entry = live(id)
      if (entry) entry.last = timers.now()
    },
    isOpen: (id) => live(id) !== undefined,
    lock(id) {
      const entry = open.get(id)
      if (entry) end(id, entry)
    },
  }
}
