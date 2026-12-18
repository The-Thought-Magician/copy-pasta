import { SCREEN_PART } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { FakeTimers } from '../test/fakes.ts'
import { type Desktop, DesktopError, type Frame, type Look } from './desktop.ts'
import {
  createLive,
  FAST_MS,
  GOOD_FRAMES,
  IDLE_MS,
  LEVELS,
  type LinkSpeed,
  linkSpeed,
  PACE,
  SLOW_MS,
} from './live.ts'

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

const geometry = (width = 1600) => ({
  width,
  height: 900,
  left: 0,
  top: 0,
  desktopWidth: 1920,
  desktopHeight: 1080,
})
const shot = (bytes = 10, hash = 'h', width = 1600): Frame => ({
  jpeg: Buffer.alloc(bytes, 7),
  hash,
  ...geometry(width),
})
const same = (hash = 'h'): Frame => ({ same: true, hash })

function setup(options: { speed?: LinkSpeed } = {}) {
  const timers = new FakeTimers()
  const posted: { t: string; [key: string]: unknown }[] = []
  const looks: Look[] = []
  const adopted: unknown[] = []
  const ended: number[] = []
  const state = {
    speed: options.speed ?? 'slow',
    allowed: true,
    // What the next looks give: a frame, or an error, or a promise to settle by hand.
    answers: [] as (Frame | Error | Promise<Frame>)[],
    desktop: undefined as Desktop | undefined,
  }
  const desktop: Desktop = {
    capture: async () => {
      throw new Error('not used')
    },
    act: async () => undefined,
    watch: async (look) => {
      looks.push(look)
      const next = state.answers.shift() ?? same()
      if (next instanceof Error) throw next
      return next
    },
  }
  state.desktop = desktop
  const live = createLive({
    desktop: () => state.desktop,
    timers,
    speed: () => state.speed as LinkSpeed,
    allowed: () => state.allowed,
    post: async (message) => void posted.push(message as never),
    adopt: (picture) => void adopted.push(picture),
    ended: (seconds) => void ended.push(seconds),
  })
  const step = async (ms: number) => {
    timers.advance(ms)
    await flush()
  }
  const images = () => posted.filter((message) => message.t === 'live.image')
  return { live, timers, posted, looks, adopted, ended, state, step, images }
}

describe('the pace', () => {
  it('is slow through the relay and fast on a direct link or through TURN', () => {
    expect(linkSpeed('relay')).toBe('slow')
    expect(linkSpeed('direct')).toBe('fast')
    expect(linkSpeed('turn')).toBe('fast')
    expect(1000 / PACE.slow.everyMs).toBeLessThanOrEqual(3)
    expect(1000 / PACE.slow.everyMs).toBeGreaterThanOrEqual(2)
    expect(1000 / PACE.fast.everyMs).toBe(10)
  })
})

describe('the live view', () => {
  it('sends the first frame in parts, then waits for the phone to show it', async () => {
    const { live, posted, state, step, images } = setup()
    state.answers.push(shot(SCREEN_PART * 2 + 5))
    live.start(undefined)
    await step(0)
    expect(posted.map((message) => message.t)).toEqual([
      'live.part',
      'live.part',
      'live.part',
      'live.image',
    ])
    expect(posted[0]).toMatchObject({ frame: 1, index: 0 })
    expect(posted[2]).toMatchObject({ frame: 1, index: 2 })
    expect(images()[0]).toEqual({
      t: 'live.image',
      frame: 1,
      parts: 3,
      bytes: SCREEN_PART * 2 + 5,
      width: 1600,
      height: 900,
    })
    state.answers.push(shot(10, 'h2'))
    await step(60_000)
    expect(images()).toHaveLength(1)
  })

  it('takes the next frame after the phone shows one, no sooner than the pace allows', async () => {
    const { live, state, step, images, looks } = setup()
    state.answers.push(shot(10, 'a'), shot(10, 'b'))
    live.start(undefined)
    await step(0)
    await step(100)
    live.ack(1)
    await flush()
    await step(299)
    expect(images()).toHaveLength(1)
    await step(1)
    expect(images()).toHaveLength(2)
    expect(looks[1]).toMatchObject({ since: 'a' })
  })

  it('sends nothing while the screen does not change, and looks every pace step', async () => {
    const { live, step, images, looks } = setup()
    live.start(undefined)
    await step(0)
    await step(400)
    await step(400)
    expect(looks).toHaveLength(3)
    expect(images()).toHaveLength(0)
  })

  it('goes at ten frames a second over a fast link, with two frames waiting at most', async () => {
    const { live, state, step, images, looks } = setup({ speed: 'fast' })
    state.answers.push(shot(10, 'a'), shot(10, 'b'), shot(10, 'c'))
    live.start(undefined)
    await step(0)
    await step(100)
    expect(images()).toHaveLength(2)
    await step(1000)
    expect(images()).toHaveLength(2)
    live.ack(1)
    await flush()
    await step(100)
    expect(images()).toHaveLength(3)
    expect(looks).toHaveLength(3)
  })

  // The phone shows frame `n`, `tookMs` after it was sent. One frame at a time, so the pace is the slow one.
  async function round(rig: ReturnType<typeof setup>, n: number, tookMs: number) {
    rig.state.answers.push(shot(10, `r${n}`))
    await rig.step(400)
    rig.timers.advance(tookMs)
    rig.live.ack(n)
    await flush()
  }

  it('lowers the quality and size when frames are shown late, down to the roughest', async () => {
    const rig = setup()
    rig.live.start(undefined)
    for (let n = 1; n <= 5; n += 1) await round(rig, n, SLOW_MS + 1)
    rig.state.answers.push(shot(10, 'last'))
    await rig.step(400)
    const levels = rig.looks.map(({ quality, maxWidth }) => ({ quality, maxWidth }))
    expect(levels).toEqual([LEVELS[0], LEVELS[1], LEVELS[2], LEVELS[3], LEVELS[3], LEVELS[3]])
  })

  it('brings a better picture back after good frames in a row, and not after a middling one', async () => {
    const rig = setup()
    rig.live.start(undefined)
    await round(rig, 1, SLOW_MS + 1)
    // Frames 2 to 4 are good, 5 is middling and starts the count again, 6 to 10 are good.
    for (const [n, took] of [
      [2, FAST_MS],
      [3, FAST_MS],
      [4, FAST_MS],
      [5, FAST_MS + 1],
      [6, FAST_MS],
      [7, FAST_MS],
      [8, FAST_MS],
      [9, FAST_MS],
    ] as const) {
      await round(rig, n, took)
    }
    expect(rig.looks.at(-1)).toMatchObject(LEVELS[1] ?? {})
    await round(rig, 10, FAST_MS)
    rig.state.answers.push(shot(10, 'after'))
    await rig.step(400)
    expect(rig.looks.at(-1)).toMatchObject(LEVELS[0] ?? {})
    expect(GOOD_FRAMES).toBe(5)
  })

  it('stays at the best picture when the frames are good', async () => {
    const { live, state, step, looks, timers } = setup({ speed: 'fast' })
    live.start(undefined)
    for (let n = 1; n <= GOOD_FRAMES + 1; n += 1) {
      state.answers.push(shot(10, `g${n}`))
      await step(n === 1 ? 0 : 100)
      timers.advance(10)
      live.ack(n)
      await flush()
    }
    expect(looks.every((look) => look.quality === LEVELS[0]?.quality)).toBe(true)
  })

  it('places the phone taps on the frame the phone showed last', async () => {
    const { live, state, step, adopted } = setup({ speed: 'fast' })
    state.answers.push(shot(10, 'a', 1600), shot(10, 'b', 1280))
    live.start(undefined)
    await step(0)
    await step(100)
    expect(adopted).toEqual([])
    live.ack(1)
    expect(adopted).toEqual([expect.objectContaining({ width: 1600 })])
    expect(adopted[0]).not.toHaveProperty('jpeg')
    expect(adopted[0]).not.toHaveProperty('hash')
    live.ack(2)
    expect(adopted.at(-1)).toMatchObject({ width: 1280 })
  })

  it('ignores an acknowledgement of a frame it did not send, or one it already had', async () => {
    const { live, state, step, adopted } = setup()
    live.ack(1)
    live.start(undefined)
    state.answers.push(shot(10, 'a'))
    await step(0)
    live.ack(9)
    live.ack(1)
    live.ack(1)
    expect(adopted).toHaveLength(1)
  })

  it('looks at the monitor the phone chose, and moves to another without a new session', async () => {
    const { live, state, step, looks, images, ended } = setup()
    state.answers.push(shot(10, 'a'))
    live.start(2)
    await step(0)
    expect(looks[0]).toMatchObject({ monitor: 2, since: undefined })
    await step(30_000)
    live.start(undefined)
    state.answers.push(shot(10, 'b'))
    await step(0)
    expect(looks[1]).toMatchObject({ monitor: undefined, since: undefined })
    expect(images().map((image) => image.frame)).toEqual([1, 2])
    live.ack(1)
    live.stop()
    expect(ended).toEqual([30])
  })

  it('ends after two minutes without an acknowledgement, and tells the phone', async () => {
    const { live, state, step, posted, ended } = setup()
    state.answers.push(shot(10, 'a'))
    live.start(undefined)
    await step(0)
    await step(IDLE_MS)
    expect(ended).toEqual([])
    await step(1)
    expect(ended).toEqual([IDLE_MS / 1000])
    expect(posted.at(-1)).toEqual({ t: 'live.end', reason: 'idle' })
  })

  it('ends after two minutes without an acknowledgement even when the screen is not changing', async () => {
    const { live, step, posted } = setup()
    live.start(undefined)
    await step(0)
    for (let n = 0; n < IDLE_MS / 400 + 1; n += 1) await step(400)
    expect(posted.at(-1)).toEqual({ t: 'live.end', reason: 'idle' })
  })

  it('keeps going while the phone acknowledges', async () => {
    const { live, state, step, ended } = setup()
    live.start(undefined)
    for (let n = 1; n <= 3; n += 1) {
      state.answers.push(shot(10, `k${n}`))
      await step(n === 1 ? 0 : 400)
      await step(IDLE_MS / 2)
      live.ack(n)
    }
    expect(ended).toEqual([])
  })

  it('stops on request without a word to the phone, once', async () => {
    const { live, state, step, posted, ended, looks } = setup()
    state.answers.push(shot(10, 'a'))
    live.start(undefined)
    await step(0)
    live.stop()
    live.stop()
    await step(10_000)
    expect(ended).toEqual([1])
    expect(posted.some((message) => message.t === 'live.end')).toBe(false)
    expect(looks).toHaveLength(1)
  })

  it('stops quietly when the phone locks', async () => {
    const { live, state, step, posted, ended } = setup()
    live.start(undefined)
    await step(0)
    state.allowed = false
    await step(400)
    expect(ended).toHaveLength(1)
    expect(posted).toEqual([])
  })

  it('drops a frame, and ends quietly, when the phone locked while it was taken', async () => {
    const { live, state, step, posted, ended } = setup()
    state.answers.push(shot(10, 'a'))
    live.start(undefined)
    state.desktop = {
      capture: async () => {
        throw new Error('unused')
      },
      act: async () => undefined,
      watch: async () => {
        state.allowed = false
        return shot(10, 'a')
      },
    }
    await step(0)
    expect(ended).toHaveLength(1)
    expect(posted).toEqual([])
  })

  it('says why when the desktop cannot be seen, and why when something else fails', async () => {
    const locked = setup()
    locked.state.answers.push(new DesktopError('desktop_locked'))
    locked.live.start(undefined)
    await locked.step(0)
    expect(locked.posted).toEqual([{ t: 'live.end', reason: 'desktop_locked' }])
    expect(locked.ended).toHaveLength(1)
    const broken = setup()
    broken.state.answers.push(new Error('boom'))
    broken.live.start(undefined)
    await broken.step(0)
    expect(broken.posted).toEqual([{ t: 'live.end', reason: 'failed' }])
  })

  it('says so when the desktop cannot watch', async () => {
    const none = setup()
    none.state.desktop = undefined
    none.live.start(undefined)
    await none.step(0)
    expect(none.posted).toEqual([{ t: 'live.end', reason: 'unsupported' }])
    const bare = setup()
    bare.state.desktop = {
      capture: async () => {
        throw new Error('unused')
      },
      act: async () => undefined,
    }
    bare.live.start(undefined)
    await bare.step(0)
    expect(bare.posted).toEqual([{ t: 'live.end', reason: 'unsupported' }])
  })

  it('drops a frame that was taken for a view that has been moved on or stopped', async () => {
    const { live, state, step, posted, images } = setup()
    let release: (frame: Frame) => void = () => undefined
    state.desktop = {
      capture: async () => {
        throw new Error('unused')
      },
      act: async () => undefined,
      watch: () =>
        new Promise<Frame>((resolve) => {
          release = resolve
        }),
    }
    live.start(1)
    await step(0)
    live.stop()
    release(shot(10, 'late'))
    await flush()
    expect(posted).toEqual([])
    live.start(1)
    await step(0)
    live.start(2)
    release(shot(10, 'late'))
    await flush()
    expect(images()).toHaveLength(0)
  })

  it('does not end a view that was moved on when the old look fails', async () => {
    const { live, state, step, posted, ended } = setup()
    let fail: (error: Error) => void = () => undefined
    state.desktop = {
      capture: async () => {
        throw new Error('unused')
      },
      act: async () => undefined,
      watch: () =>
        new Promise<Frame>((_resolve, reject) => {
          fail = reject
        }),
    }
    live.start(1)
    await step(0)
    live.start(2)
    fail(new Error('late'))
    await flush()
    expect(posted).toEqual([])
    expect(ended).toEqual([])
  })

  it('ends when the phone stops during the sending of a frame', async () => {
    const timers = new FakeTimers()
    const posted: string[] = []
    const ended: number[] = []
    let live: ReturnType<typeof createLive> | undefined
    live = createLive({
      desktop: () => ({
        capture: async () => {
          throw new Error('unused')
        },
        act: async () => undefined,
        watch: async () => shot(SCREEN_PART + 1),
      }),
      timers,
      speed: () => 'slow',
      allowed: () => true,
      post: async (message) => {
        posted.push(message.t)
        live?.stop()
      },
      adopt: () => undefined,
      ended: (seconds) => void ended.push(seconds),
    })
    live.start(undefined)
    timers.advance(0)
    await flush()
    expect(posted).toEqual(['live.part'])
    expect(ended).toHaveLength(1)
    timers.advance(10_000)
    await flush()
    expect(posted).toEqual(['live.part'])
  })

  it('follows the speed of the link as it changes', async () => {
    const { live, state, step, images } = setup({ speed: 'slow' })
    state.answers.push(shot(10, 'a'), shot(10, 'b'))
    live.start(undefined)
    await step(0)
    state.speed = 'fast'
    await step(1)
    expect(images()).toHaveLength(1)
    live.ack(1)
    await flush()
    await step(100)
    expect(images()).toHaveLength(2)
  })
})
