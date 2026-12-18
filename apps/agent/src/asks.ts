import { type Ask, MAX_ASKS } from '@copy-pasta/protocol'
import type { Timers } from './timers.ts'

export type AskInput = Pick<Ask, 'tool' | 'detail' | 'term' | 'label'>
export type AskResult = 'allow' | 'deny' | 'none'
export type AskJob = { ask: Ask; answer: Promise<AskResult>; cancel(): void }
export type AskWatcher = { added(ask: Ask): void; gone(id: string): void }

// Permission questions that Claude Code is waiting on. Nothing here is kept on disk.
export type Asks = {
  // Waits at most `waitMs`, then answers `none`, which makes the hook fall back to Claude Code's own prompt.
  open(input: AskInput, waitMs: number): AskJob
  list(): Ask[]
  // The question if it was still waiting.
  answer(id: string, allow: boolean): Ask | undefined
  watch(watcher: AskWatcher): () => void
}

export function createAsks(deps: { timers: Timers; newId(): string }): Asks {
  const { timers, newId } = deps
  const waiting = new Map<string, { ask: Ask; settle(result: AskResult): void }>()
  const watchers = new Set<AskWatcher>()

  function finish(id: string, result: AskResult): Ask | undefined {
    const entry = waiting.get(id)
    if (!entry) return undefined
    waiting.delete(id)
    entry.settle(result)
    for (const watcher of watchers) watcher.gone(id)
    return entry.ask
  }

  return {
    open(input, waitMs) {
      if (waiting.size >= MAX_ASKS) throw new Error('too many questions are waiting')
      const ask: Ask = { id: newId(), at: timers.now(), ...input }
      const { promise: answer, resolve: settle } = Promise.withResolvers<AskResult>()
      const stop = timers.after(waitMs, () => finish(ask.id, 'none'))
      waiting.set(ask.id, {
        ask,
        settle(result) {
          stop()
          settle(result)
        },
      })
      for (const watcher of watchers) watcher.added(ask)
      return { ask, answer, cancel: () => void finish(ask.id, 'none') }
    },
    list: () => [...waiting.values()].map((entry) => entry.ask),
    answer: (id, allow) => finish(id, allow ? 'allow' : 'deny'),
    watch(watcher) {
      watchers.add(watcher)
      return () => void watchers.delete(watcher)
    },
  }
}
