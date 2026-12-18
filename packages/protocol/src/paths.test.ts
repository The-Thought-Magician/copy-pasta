import { describe, expect, it, vi } from 'vitest'
import { encodeDataFrame } from './frame.ts'
import { createPaths, FAIL_MS, STALL_MS } from './paths.ts'

function frame(counter: number, size = 4): Uint8Array<ArrayBuffer> {
  return encodeDataFrame(BigInt(counter), new Uint8Array(size).fill(counter))
}

function counters(frames: Uint8Array[]): number[] {
  return frames.map((bytes) => Number(new DataView(bytes.buffer, bytes.byteOffset).getBigUint64(1)))
}

function setup() {
  const delivered: Uint8Array[] = []
  const relayed: Uint8Array[] = []
  const timers: { task: () => void; ms: number; live: boolean }[] = []
  const stalled = vi.fn()
  const failed = vi.fn()
  const paths = createPaths({
    relay: (bytes) => void relayed.push(bytes),
    deliver: (bytes) => void delivered.push(bytes),
    schedule: (task, ms) => {
      const timer = { task, ms, live: true }
      timers.push(timer)
      return () => {
        timer.live = false
      }
    },
    failed,
  })
  paths.onStall(stalled)
  const fire = () => {
    const timer = timers.find((entry) => entry.live)
    if (!timer) throw new Error('no timer')
    timer.live = false
    timer.task()
  }
  return { paths, delivered, relayed, timers, stalled, failed, fire }
}

describe('sending', () => {
  it('goes over the relay until a direct path is set', () => {
    const { paths, relayed } = setup()
    expect(paths.active()).toBe('relay')
    paths.send(frame(0))
    const direct: Uint8Array[] = []
    paths.useDirect((bytes) => void direct.push(bytes))
    expect(paths.active()).toBe('direct')
    paths.send(frame(1))
    expect(counters(relayed)).toEqual([0])
    expect(counters(direct)).toEqual([1])
    paths.useDirect(undefined)
    paths.send(frame(2))
    expect(counters(relayed)).toEqual([0, 2])
  })

  it('sends a control frame over the relay even on the direct path', () => {
    const { paths, relayed } = setup()
    paths.useDirect(() => {
      throw new Error('not for control frames')
    })
    paths.send(new Uint8Array([0, 123]))
    expect(relayed).toHaveLength(1)
  })

  it('falls back to the relay when the direct send throws', () => {
    const { paths, relayed } = setup()
    paths.useDirect(() => {
      throw new Error('closed')
    })
    paths.send(frame(0))
    expect(counters(relayed)).toEqual([0])
  })

  it('returns what the relay returns', async () => {
    const result = Promise.resolve()
    const paths = createPaths({
      relay: () => result,
      deliver: () => undefined,
      schedule: () => () => undefined,
      failed: () => undefined,
    })
    expect(paths.send(frame(0))).toBe(result)
  })
})

describe('receiving', () => {
  it('passes frames straight through until merging starts, and control frames always', () => {
    const { paths, delivered } = setup()
    paths.receive(new Uint8Array([0, 1]))
    paths.receive(frame(0))
    paths.receive(frame(5))
    expect(delivered).toHaveLength(3)
    expect(paths.next()).toBe(6n)
  })

  it('puts frames from two paths in order and drops copies', () => {
    const { paths, delivered, timers } = setup()
    paths.merge()
    paths.receive(frame(2))
    paths.receive(frame(2))
    paths.receive(frame(1))
    expect(delivered).toHaveLength(0)
    paths.receive(frame(0))
    expect(counters(delivered)).toEqual([0, 1, 2])
    paths.receive(frame(1))
    expect(counters(delivered)).toEqual([0, 1, 2])
    expect(paths.next()).toBe(3n)
    expect(timers.every((timer) => !timer.live)).toBe(true)
  })

  it('asks for a resend when a frame is missing, and gives up later', () => {
    const { paths, stalled, failed, fire, timers } = setup()
    paths.merge()
    paths.receive(frame(1))
    paths.receive(frame(2))
    expect(timers.filter((timer) => timer.live)).toHaveLength(1)
    expect(timers[0]?.ms).toBe(STALL_MS)
    fire()
    expect(stalled).toHaveBeenCalledTimes(1)
    expect(failed).not.toHaveBeenCalled()
    expect(timers.at(-1)?.ms).toBe(FAIL_MS - STALL_MS)
    fire()
    expect(failed).toHaveBeenCalledTimes(1)
  })

  it('starts the wait again when some frames arrive but a gap stays', () => {
    const { paths, delivered, timers } = setup()
    paths.merge()
    paths.receive(frame(2))
    paths.receive(frame(0))
    expect(counters(delivered)).toEqual([0])
    expect(timers.filter((timer) => timer.live)).toHaveLength(1)
    expect(timers.length).toBe(2)
  })

  it('fails when too many frames wait', () => {
    const { paths, failed } = setup()
    paths.merge()
    for (let i = 1; i <= 256; i++) paths.receive(frame(i, 1))
    expect(failed).not.toHaveBeenCalled()
    paths.receive(frame(300, 1))
    expect(failed).toHaveBeenCalledTimes(1)
  })

  it('fails when the waiting frames are too large', () => {
    const { paths, failed } = setup()
    paths.merge()
    for (let i = 1; i <= 30; i++) paths.receive(frame(i, 290_000))
    expect(failed).toHaveBeenCalled()
  })
})

describe('resend', () => {
  it('sends the frames that went the direct way from the counter on, over the relay', async () => {
    const { paths, relayed } = setup()
    paths.send(frame(0))
    paths.useDirect(() => undefined)
    paths.send(frame(1))
    paths.send(frame(2))
    paths.send(frame(3))
    relayed.length = 0
    paths.resend(2n)
    await Promise.resolve()
    expect(counters(relayed)).toEqual([2, 3])
  })

  it('sends a frame again only once, and forget drops what is kept', () => {
    const { paths, relayed } = setup()
    paths.useDirect(() => undefined)
    paths.send(frame(0))
    paths.send(frame(1))
    relayed.length = 0
    paths.resend(0n)
    paths.resend(0n)
    expect(counters(relayed)).toEqual([0, 1])
    paths.send(frame(2))
    paths.forget()
    paths.forget()
    relayed.length = 0
    paths.resend(2n)
    expect(relayed).toHaveLength(0)
  })

  it('ignores a rejected relay send', async () => {
    const paths = createPaths({
      relay: () => Promise.reject(new Error('gone')),
      deliver: () => undefined,
      schedule: () => () => undefined,
      failed: () => undefined,
    })
    paths.useDirect(() => undefined)
    paths.send(frame(0))
    paths.resend(0n)
    await Promise.resolve()
  })

  it('fails when frames it needs were forgotten', () => {
    const { paths, failed } = setup()
    paths.useDirect(() => undefined)
    for (let i = 0; i < 20; i++) paths.send(frame(i, 290_000))
    paths.resend(0n)
    expect(failed).toHaveBeenCalledTimes(1)
    paths.resend(19n)
    expect(failed).toHaveBeenCalledTimes(1)
  })

  it('forgets everything on close', () => {
    const { paths, relayed, timers } = setup()
    paths.merge()
    paths.receive(frame(3))
    paths.useDirect(() => undefined)
    paths.send(frame(0))
    paths.close()
    paths.resend(0n)
    expect(relayed).toHaveLength(0)
    expect(timers.every((timer) => !timer.live)).toBe(true)
  })
})

describe('a stall nobody listens for', () => {
  it('is not an error', () => {
    const timers: (() => void)[] = []
    const paths = createPaths({
      relay: () => undefined,
      deliver: () => undefined,
      schedule: (task) => {
        timers.push(task)
        return () => undefined
      },
      failed: () => undefined,
    })
    paths.merge()
    paths.receive(frame(2))
    expect(() => timers[0]?.()).not.toThrow()
  })
})
