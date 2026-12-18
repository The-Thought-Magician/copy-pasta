import { describe, expect, it } from 'vitest'
import { FakeTimers } from '../test/fakes.ts'
import { type AskWatcher, createAsks } from './asks.ts'

const input = { tool: 'Bash', detail: 'ls', term: null, label: null }

function setup() {
  const timers = new FakeTimers()
  let next = 0
  const asks = createAsks({ timers, newId: () => `id${next++}` })
  const seen: string[] = []
  const watcher: AskWatcher = {
    added: (ask) => seen.push(`added ${ask.id}`),
    gone: (id) => seen.push(`gone ${id}`),
  }
  return { timers, asks, seen, watcher }
}

describe('asks', () => {
  it('waits for an answer and tells the watchers', async () => {
    const { asks, seen, watcher, timers } = setup()
    asks.watch(watcher)
    const job = asks.open(input, 1000)
    expect(job.ask).toEqual({ id: 'id0', at: timers.now(), ...input })
    expect(asks.list()).toEqual([job.ask])
    expect(asks.answer('id0', true)).toEqual(job.ask)
    expect(await job.answer).toBe('allow')
    expect(asks.list()).toEqual([])
    expect(seen).toEqual(['added id0', 'gone id0'])
    expect(timers.pending).toBe(0)
  })

  it('answers deny, and refuses a second answer or an unknown question', async () => {
    const { asks } = setup()
    const job = asks.open(input, 1000)
    expect(asks.answer('id0', false)).toBeDefined()
    expect(await job.answer).toBe('deny')
    expect(asks.answer('id0', true)).toBeUndefined()
    expect(asks.answer('nope', true)).toBeUndefined()
  })

  it('gives up after the wait, so that Claude Code asks on the laptop', async () => {
    const { asks, timers, seen, watcher } = setup()
    asks.watch(watcher)
    const job = asks.open(input, 1000)
    timers.advance(1000)
    expect(await job.answer).toBe('none')
    expect(seen).toEqual(['added id0', 'gone id0'])
  })

  it('stops when the hook goes away, once', async () => {
    const { asks, seen, watcher } = setup()
    asks.watch(watcher)
    const job = asks.open(input, 1000)
    job.cancel()
    job.cancel()
    expect(await job.answer).toBe('none')
    expect(seen).toEqual(['added id0', 'gone id0'])
  })

  it('stops telling a watcher that left', () => {
    const { asks, seen, watcher } = setup()
    asks.watch(watcher)()
    asks.open(input, 1000)
    expect(seen).toEqual([])
  })

  it('holds at most eight questions', () => {
    const { asks } = setup()
    for (let i = 0; i < 8; i++) asks.open(input, 1000)
    expect(() => asks.open(input, 1000)).toThrow('too many questions')
  })
})
