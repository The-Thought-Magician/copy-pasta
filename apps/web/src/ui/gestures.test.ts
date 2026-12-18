import { describe, expect, it } from 'vitest'
import { FakeScheduler } from '../../test/scheduler.ts'
import {
  createRecognizer,
  DOUBLE_MS,
  type Gesture,
  HOLD_MS,
  LONG_MS,
  type Mode,
  PINCH_PX,
  SLOP,
  TAP_MS,
} from './gestures.ts'

function rig(mode: Mode = 'trackpad') {
  const scheduler = new FakeScheduler()
  const seen: Gesture[] = []
  const r = createRecognizer({ schedule: scheduler.schedule, emit: (g) => seen.push(g), mode })
  const sample = (id: number, x: number, y: number, t: number) => ({ id, x, y, t })
  return { scheduler, seen, r, sample }
}

describe('a tap', () => {
  it('waits for a second tap, then is a tap', () => {
    const { r, seen, scheduler, sample } = rig()
    r.down(sample(1, 50, 60, 0))
    r.up(sample(1, 50, 60, 80))
    expect(seen).toEqual([])
    expect(scheduler.pending.map((job) => job.ms)).toEqual([DOUBLE_MS])
    scheduler.fireMs(DOUBLE_MS)
    expect(seen).toEqual([{ kind: 'tap', x: 50, y: 60 }])
  })

  it('is not a tap when the finger stayed down too long', () => {
    const { r, seen, scheduler, sample } = rig()
    r.down(sample(1, 5, 5, 0))
    r.up(sample(1, 5, 5, TAP_MS + 1))
    expect(scheduler.pending).toEqual([])
    expect(seen).toEqual([])
  })

  it('goes out at once when another touch starts far from it', () => {
    const { r, seen, sample } = rig()
    r.down(sample(1, 5, 5, 0))
    r.up(sample(1, 5, 5, 50))
    r.down(sample(1, 200, 200, 100))
    expect(seen).toEqual([{ kind: 'tap', x: 5, y: 5 }])
  })

  it('goes out at once when two fingers come down on it', () => {
    const { r, seen, sample } = rig()
    r.down(sample(1, 5, 5, 0))
    r.up(sample(1, 5, 5, 50))
    r.down(sample(1, 9, 9, 100))
    r.down(sample(2, 90, 9, 110))
    expect(seen).toEqual([{ kind: 'tap', x: 5, y: 5 }])
  })

  it('stays a tap inside the slop', () => {
    const { r, seen, scheduler, sample } = rig()
    r.down(sample(1, 5, 5, 0))
    r.move(sample(1, 5 + SLOP - 2, 5, 20))
    r.up(sample(1, 5 + SLOP - 2, 5, 60))
    scheduler.fireMs(DOUBLE_MS)
    expect(seen).toEqual([{ kind: 'tap', x: 5 + SLOP - 2, y: 5 }])
  })
})

describe('two quick taps', () => {
  it('are a double click at the first', () => {
    const { r, seen, scheduler, sample } = rig()
    r.down(sample(1, 50, 50, 0))
    r.up(sample(1, 50, 50, 40))
    r.down(sample(1, 60, 52, 120))
    expect(scheduler.pending.map((job) => job.ms)).toEqual([HOLD_MS])
    r.up(sample(1, 60, 52, 160))
    expect(seen).toEqual([{ kind: 'double', x: 50, y: 50 }])
    expect(scheduler.pending).toEqual([])
  })

  it('are a double click in touch mode too', () => {
    const { r, seen, scheduler, sample } = rig('touch')
    r.down(sample(1, 50, 50, 0))
    r.up(sample(1, 50, 50, 40))
    r.down(sample(1, 50, 50, 120))
    r.up(sample(1, 50, 50, 160))
    expect(seen).toEqual([{ kind: 'double', x: 50, y: 50 }])
    expect(scheduler.pending).toEqual([])
  })

  it('do not pair up when the second is far away', () => {
    const { r, seen, scheduler, sample } = rig()
    r.down(sample(1, 50, 50, 0))
    r.up(sample(1, 50, 50, 40))
    r.down(sample(1, 250, 250, 120))
    r.up(sample(1, 250, 250, 150))
    scheduler.fireMs(DOUBLE_MS)
    expect(seen).toEqual([
      { kind: 'tap', x: 50, y: 50 },
      { kind: 'tap', x: 250, y: 250 },
    ])
  })

  it('end in nothing when the second was held a long time without moving, in touch mode', () => {
    const { r, seen, sample } = rig('touch')
    r.down(sample(1, 50, 50, 0))
    r.up(sample(1, 50, 50, 40))
    r.down(sample(1, 50, 50, 120))
    r.up(sample(1, 50, 50, 120 + TAP_MS + 5))
    expect(seen).toEqual([])
  })
})

describe('one finger in trackpad mode', () => {
  it('moves the pointer by the distance of the finger, the slop included at first', () => {
    const { r, seen, sample } = rig()
    r.down(sample(1, 100, 100, 0))
    r.move(sample(1, 103, 100, 10))
    expect(seen).toEqual([])
    r.move(sample(1, 120, 110, 20))
    r.move(sample(1, 125, 110, 30))
    expect(seen).toEqual([
      { kind: 'move', dx: 20, dy: 10, dt: 20 },
      { kind: 'move', dx: 5, dy: 0, dt: 10 },
    ])
    r.up(sample(1, 125, 110, 40))
    expect(seen).toHaveLength(2)
  })

  it('does not tap after a move', () => {
    const { r, scheduler, sample } = rig()
    r.down(sample(1, 100, 100, 0))
    r.move(sample(1, 150, 100, 20))
    r.up(sample(1, 150, 100, 30))
    expect(scheduler.pending).toEqual([])
  })
})

describe('one finger in touch mode', () => {
  it('pans the picture', () => {
    const { r, seen, sample } = rig('touch')
    r.down(sample(1, 100, 100, 0))
    r.move(sample(1, 120, 100, 20))
    r.move(sample(1, 125, 90, 30))
    expect(seen).toEqual([
      { kind: 'pan', dx: 20, dy: 0 },
      { kind: 'pan', dx: 5, dy: -10 },
    ])
  })

  it('is a right click after a long press, and the lift is not a tap', () => {
    const { r, seen, scheduler, sample } = rig('touch')
    r.down(sample(1, 70, 80, 0))
    expect(scheduler.pending.map((job) => job.ms)).toEqual([LONG_MS])
    scheduler.fireMs(LONG_MS)
    expect(seen).toEqual([{ kind: 'right', x: 70, y: 80 }])
    r.up(sample(1, 70, 80, LONG_MS + 10))
    expect(scheduler.pending).toEqual([])
    expect(seen).toHaveLength(1)
  })

  it('is not a long press when the finger moved or lifted first', () => {
    const { r, seen, scheduler, sample } = rig('touch')
    r.down(sample(1, 70, 80, 0))
    r.move(sample(1, 170, 80, 50))
    expect(scheduler.pending).toEqual([])
    r.up(sample(1, 170, 80, 60))
    r.down(sample(1, 70, 80, 1000))
    r.up(sample(1, 70, 80, 1030))
    expect(scheduler.pending.map((job) => job.ms)).toEqual([DOUBLE_MS])
    expect(seen.map((g) => g.kind)).toEqual(['pan'])
  })

  it('ignores a long press timer that fires after the finger went away', () => {
    const { r, seen, scheduler, sample } = rig('touch')
    r.down(sample(1, 70, 80, 0))
    const job = scheduler.pending[0]
    r.cancel()
    job?.fn()
    expect(seen).toEqual([])
  })

  it('ignores a long press timer that fires after the finger moved', () => {
    const { r, seen, scheduler, sample } = rig('touch')
    r.down(sample(1, 70, 80, 0))
    const job = scheduler.pending[0]
    r.move(sample(1, 170, 80, 20))
    job?.fn()
    expect(seen).toEqual([{ kind: 'pan', dx: 100, dy: 0 }])
  })
})

describe('a drag with double tap and hold', () => {
  it('starts after the hold, follows the finger and ends at the lift', () => {
    const { r, seen, scheduler, sample } = rig()
    r.down(sample(1, 50, 50, 0))
    r.up(sample(1, 50, 50, 40))
    r.down(sample(1, 52, 50, 120))
    scheduler.fireMs(HOLD_MS)
    expect(seen).toEqual([{ kind: 'drag-start', x: 52, y: 50 }])
    r.move(sample(1, 80, 70, 400))
    r.up(sample(1, 80, 70, 450))
    expect(seen).toEqual([
      { kind: 'drag-start', x: 52, y: 50 },
      { kind: 'drag-move', dx: 28, dy: 20, dt: 280, x: 80, y: 70 },
      { kind: 'drag-end', x: 80, y: 70 },
    ])
  })

  it('starts at once when the second touch moves before the hold is over', () => {
    const { r, seen, scheduler, sample } = rig()
    r.down(sample(1, 50, 50, 0))
    r.up(sample(1, 50, 50, 40))
    r.down(sample(1, 50, 50, 120))
    r.move(sample(1, 90, 50, 150))
    expect(seen).toEqual([
      { kind: 'drag-start', x: 50, y: 50 },
      { kind: 'drag-move', dx: 40, dy: 0, dt: 30, x: 90, y: 50 },
    ])
    expect(scheduler.pending).toEqual([])
  })

  it('ignores a hold timer that fires after the finger lifted', () => {
    const { r, seen, scheduler, sample } = rig()
    r.down(sample(1, 50, 50, 0))
    r.up(sample(1, 50, 50, 40))
    r.down(sample(1, 50, 50, 120))
    const job = scheduler.pending[0]
    r.cancel()
    job?.fn()
    expect(seen).toEqual([])
  })

  it('ends when a second finger comes down, and the rest of the touch does nothing', () => {
    const { r, seen, scheduler, sample } = rig()
    r.down(sample(1, 50, 50, 0))
    r.up(sample(1, 50, 50, 40))
    r.down(sample(1, 50, 50, 120))
    scheduler.fireMs(HOLD_MS)
    r.down(sample(2, 70, 70, 400))
    r.move(sample(1, 90, 90, 410))
    r.up(sample(2, 70, 70, 420))
    r.up(sample(1, 90, 90, 430))
    expect(seen.map((g) => g.kind)).toEqual(['drag-start', 'drag-end'])
  })

  it('is ended by a cancel at the place the finger was', () => {
    const { r, seen, scheduler, sample } = rig()
    r.down(sample(1, 50, 50, 0))
    r.up(sample(1, 50, 50, 40))
    r.down(sample(1, 52, 50, 120))
    scheduler.fireMs(HOLD_MS)
    r.cancel()
    expect(seen).toEqual([
      { kind: 'drag-start', x: 52, y: 50 },
      { kind: 'drag-end', x: 52, y: 50 },
    ])
  })

  it('in touch mode, a held second touch is nothing special', () => {
    const { r, seen, scheduler, sample } = rig('touch')
    r.down(sample(1, 50, 50, 0))
    r.up(sample(1, 50, 50, 40))
    r.down(sample(1, 50, 50, 120))
    expect(scheduler.pending.map((job) => job.ms)).toEqual([LONG_MS].slice(0, 0))
    r.move(sample(1, 90, 50, 150))
    expect(seen).toEqual([{ kind: 'pan', dx: 40, dy: 0 }])
  })
})

describe('an armed drag', () => {
  it('takes the next touch as a drag from where it starts, once', () => {
    const { r, seen, scheduler, sample } = rig('touch')
    r.armDrag()
    r.down(sample(1, 20, 30, 0))
    r.move(sample(1, 60, 30, 20))
    r.up(sample(1, 60, 30, 40))
    expect(seen).toEqual([
      { kind: 'drag-start', x: 20, y: 30 },
      { kind: 'drag-move', dx: 40, dy: 0, dt: 20, x: 60, y: 30 },
      { kind: 'drag-end', x: 60, y: 30 },
    ])
    r.down(sample(1, 20, 30, 1000))
    expect(seen).toHaveLength(3)
    expect(scheduler.pending.map((job) => job.ms)).toEqual([LONG_MS])
  })
})

describe('two fingers', () => {
  it('tapping together is a right click at the middle', () => {
    const { r, seen, sample } = rig()
    r.down(sample(1, 40, 100, 0))
    r.down(sample(2, 80, 100, 10))
    r.up(sample(1, 40, 100, 60))
    r.up(sample(2, 80, 100, 70))
    expect(seen).toEqual([{ kind: 'right', x: 60, y: 100 }])
  })

  it('held too long is not a right click', () => {
    const { r, seen, sample } = rig()
    r.down(sample(1, 40, 100, 0))
    r.down(sample(2, 80, 100, 10))
    r.up(sample(1, 40, 100, 10 + TAP_MS + 1))
    r.up(sample(2, 80, 100, 10 + TAP_MS + 5))
    expect(seen).toEqual([])
  })

  it('moving together scrolls, from where the middle was', () => {
    const { r, seen, sample } = rig()
    r.down(sample(1, 40, 100, 0))
    r.down(sample(2, 80, 100, 5))
    r.move(sample(1, 40, 95, 20))
    r.move(sample(2, 80, 95, 21))
    expect(seen).toEqual([])
    r.move(sample(1, 40, 85, 25))
    r.move(sample(2, 80, 85, 26))
    r.move(sample(1, 40, 70, 30))
    r.move(sample(2, 80, 70, 31))
    expect(seen.every((g) => g.kind === 'scroll')).toBe(true)
    expect(seen.reduce((sum, g) => sum + (g.kind === 'scroll' ? g.dy : 0), 0)).toBe(-30)
    expect(seen[0]).toMatchObject({ x: 60 })
    r.up(sample(1, 40, 70, 40))
    const count = seen.length
    r.up(sample(2, 80, 70, 41))
    expect(seen).toHaveLength(count)
  })

  it('moving apart pinches, with the middle and how far it moved', () => {
    const { r, seen, sample } = rig()
    r.down(sample(1, 100, 100, 0))
    r.down(sample(2, 140, 100, 5))
    r.move(sample(2, 140 + PINCH_PX - 4, 100, 10))
    expect(seen).toEqual([])
    r.move(sample(2, 180, 100, 20))
    r.move(sample(1, 80, 100, 30))
    expect(seen).toEqual([
      { kind: 'pinch', factor: 2, x: 140, y: 100, dx: 20, dy: 0 },
      { kind: 'pinch', factor: 1.25, x: 130, y: 100, dx: -10, dy: 0 },
    ])
  })

  it('keeps being a pinch when the distance stops changing', () => {
    const { r, seen, sample } = rig()
    r.down(sample(1, 100, 100, 0))
    r.down(sample(2, 140, 100, 5))
    r.move(sample(2, 180, 100, 20))
    r.move(sample(1, 140, 120, 30))
    r.move(sample(2, 180, 120, 31))
    expect(seen.every((g) => g.kind === 'pinch')).toBe(true)
  })

  it('a pinch of fingers that start on the same spot still has a factor', () => {
    const { r, seen, sample } = rig()
    r.down(sample(1, 100, 100, 0))
    r.down(sample(2, 100, 100, 5))
    r.move(sample(2, 140, 100, 20))
    expect(seen).toEqual([{ kind: 'pinch', factor: 40, x: 120, y: 100, dx: 20, dy: 0 }])
  })

  it('ignores a move of a finger that is not down', () => {
    const { r, seen, sample } = rig()
    r.move(sample(9, 1, 1, 0))
    r.up(sample(9, 1, 1, 0))
    expect(seen).toEqual([])
  })

  it('does nothing for a lone finger that stays after the other lifted', () => {
    const { r, seen, scheduler, sample } = rig()
    r.down(sample(1, 40, 100, 0))
    r.down(sample(2, 80, 100, 5))
    for (const [n, y] of [80, 60].entries()) {
      r.move(sample(1, 40, y, 20 + n * 2))
      r.move(sample(2, 80, y, 21 + n * 2))
    }
    const before = seen.length
    r.up(sample(2, 80, 60, 30))
    r.move(sample(1, 40, 20, 40))
    r.up(sample(1, 40, 20, 50))
    expect(seen).toHaveLength(before)
    expect(seen.every((g) => g.kind === 'scroll')).toBe(true)
    expect(scheduler.pending).toEqual([])
    r.down(sample(1, 40, 20, 100))
    r.up(sample(1, 40, 20, 120))
    expect(scheduler.pending.map((job) => job.ms)).toEqual([DOUBLE_MS])
  })
})

describe('three fingers and more', () => {
  it('do nothing, and the gesture stays ignored until every finger lifts', () => {
    const { r, seen, scheduler, sample } = rig()
    r.down(sample(1, 10, 10, 0))
    r.down(sample(2, 50, 10, 5))
    r.down(sample(3, 90, 10, 8))
    r.move(sample(1, 10, 100, 20))
    r.up(sample(3, 90, 10, 30))
    r.up(sample(2, 50, 10, 31))
    r.down(sample(4, 300, 300, 32))
    r.up(sample(4, 300, 300, 40))
    r.up(sample(1, 10, 100, 41))
    expect(seen).toEqual([])
    expect(scheduler.pending).toEqual([])
    r.down(sample(1, 10, 10, 100))
    r.up(sample(1, 10, 10, 120))
    expect(scheduler.pending.map((job) => job.ms)).toEqual([DOUBLE_MS])
  })

  it('end a drag in progress', () => {
    const { r, seen, sample } = rig()
    r.armDrag()
    r.down(sample(1, 10, 10, 0))
    r.down(sample(2, 50, 10, 5))
    r.down(sample(3, 90, 10, 8))
    expect(seen.map((g) => g.kind)).toEqual(['drag-start', 'drag-end'])
  })

  it('drop a tap that was waiting', () => {
    const { r, seen, scheduler, sample } = rig()
    r.down(sample(1, 10, 10, 0))
    r.up(sample(1, 10, 10, 20))
    r.down(sample(1, 200, 200, 30))
    r.down(sample(2, 210, 200, 31))
    r.down(sample(3, 220, 200, 32))
    expect(scheduler.pending).toEqual([])
    expect(seen).toEqual([{ kind: 'tap', x: 10, y: 10 }])
  })
})

describe('changing the mode and giving up', () => {
  it('drops a tap that was waiting when the mode changes', () => {
    const { r, seen, scheduler, sample } = rig()
    r.down(sample(1, 10, 10, 0))
    r.up(sample(1, 10, 10, 20))
    r.setMode('touch')
    expect(scheduler.pending).toEqual([])
    r.down(sample(1, 10, 10, 100))
    expect(scheduler.pending.map((job) => job.ms)).toEqual([LONG_MS])
    expect(seen).toEqual([])
  })

  it('cancel drops everything and the next touch starts clean', () => {
    const { r, seen, scheduler, sample } = rig()
    r.down(sample(1, 10, 10, 0))
    r.up(sample(1, 10, 10, 20))
    r.down(sample(1, 12, 10, 50))
    r.cancel()
    expect(scheduler.pending).toEqual([])
    r.up(sample(1, 12, 10, 60))
    r.down(sample(1, 12, 10, 500))
    r.up(sample(1, 12, 10, 520))
    scheduler.fireMs(DOUBLE_MS)
    expect(seen).toEqual([{ kind: 'tap', x: 12, y: 10 }])
  })
})
