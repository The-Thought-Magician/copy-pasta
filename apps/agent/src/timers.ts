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

export function every(timers: Timers, ms: number, fn: () => void): () => void {
  let cancel = timers.after(ms, tick)
  function tick(): void {
    fn()
    cancel = timers.after(ms, tick)
  }
  return () => cancel()
}
