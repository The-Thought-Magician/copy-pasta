// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeRedis } from '../../test/fake-redis.ts'
import { createRedisBus } from './redis.ts'

beforeEach(() => FakeRedis.reset())
afterEach(() => vi.useRealTimers())

describe('createRedisBus', () => {
  it('opens one publisher and one subscriber, both lazy', () => {
    createRedisBus('redis://x', FakeRedis)
    expect(FakeRedis.instances).toHaveLength(2)
    expect(FakeRedis.instances.map((r) => r.options.lazyConnect)).toEqual([true, true])
    expect(FakeRedis.instances.every((r) => r.errorListeners.length === 1)).toBe(true)
  })

  it('swallows connection errors so they cannot crash the function', () => {
    createRedisBus('redis://x', FakeRedis)
    for (const redis of FakeRedis.instances) {
      expect(() => redis.errorListeners[0]?.(new Error('boom'))).not.toThrow()
    }
  })

  it('delivers a published message to the handler of its channel only', async () => {
    const bus = createRedisBus('redis://x', FakeRedis)
    const got: number[][] = []
    const other: number[][] = []
    await bus.subscribe('a', (m) => got.push([...m]))
    await bus.subscribe('b', (m) => other.push([...m]))
    expect(await bus.publish('a', new Uint8Array([1, 2]))).toBe(1)
    expect(got).toEqual([[1, 2]])
    expect(other).toEqual([])
  })

  it('reports zero receivers when nobody listens', async () => {
    const bus = createRedisBus('redis://x', FakeRedis)
    expect(await bus.publish('nobody', new Uint8Array([1]))).toBe(0)
  })

  it('stops delivering after unsubscribe', async () => {
    const bus = createRedisBus('redis://x', FakeRedis)
    const got: number[][] = []
    await bus.subscribe('a', (m) => got.push([...m]))
    await bus.unsubscribe('a')
    expect(await bus.publish('a', new Uint8Array([1]))).toBe(0)
    expect(got).toEqual([])
  })

  it('ignores messages for a channel it no longer tracks', async () => {
    const bus = createRedisBus('redis://x', FakeRedis)
    await bus.subscribe('a', () => {})
    await bus.unsubscribe('a')
    const sub = FakeRedis.instances[1]
    expect(() => sub?.listeners[0]?.(Buffer.from('a'), Buffer.from([1]))).not.toThrow()
  })

  it('gives up on a silent link within seconds, so a frozen instance does not hang a publish', () => {
    createRedisBus('redis://x', FakeRedis)
    for (const redis of FakeRedis.instances) {
      expect(redis.options).toMatchObject({ socketTimeout: 5000, commandTimeout: 5000 })
    }
  })

  it('pings the subscriber, and only the subscriber, so a quiet link is not mistaken for a dead one', () => {
    vi.useFakeTimers()
    createRedisBus('redis://x', FakeRedis)
    const [pub, sub] = FakeRedis.instances
    vi.advanceTimersByTime(3999)
    expect(sub?.pings).toBe(0)
    vi.advanceTimersByTime(1)
    expect(sub?.pings).toBe(1)
    vi.advanceTimersByTime(8000)
    expect(sub?.pings).toBe(3)
    expect(pub?.pings).toBe(0)
  })

  it('does not let a failed ping crash the function', async () => {
    vi.useFakeTimers()
    createRedisBus('redis://x', FakeRedis)
    const sub = FakeRedis.instances[1]
    if (sub) sub.failPing = true
    await vi.advanceTimersByTimeAsync(4000)
    expect(sub?.pings).toBe(1)
  })

  it('tells the relay when the subscriber link drops, but not the publisher', () => {
    const bus = createRedisBus('redis://x', FakeRedis)
    const lost = vi.fn()
    bus.onLost(lost)
    FakeRedis.instances[0]?.drop()
    expect(lost).not.toHaveBeenCalled()
    FakeRedis.instances[1]?.drop()
    expect(lost).toHaveBeenCalledOnce()
  })
})
