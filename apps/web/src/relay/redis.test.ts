// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { FakeRedis } from '../../test/fake-redis.ts'
import { createRedisBus } from './redis.ts'

beforeEach(() => FakeRedis.reset())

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
})
