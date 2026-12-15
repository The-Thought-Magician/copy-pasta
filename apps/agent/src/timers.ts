export type Timers = {
  now(): number
  after(ms: number, fn: () => void): () => void
}

export const realTimers: Timers = {
  now: () => Date.now(),
  after(ms, fn) {
    const timer = setTimeout(fn, ms)
    return () => clearTimeout(timer)
  },
}
