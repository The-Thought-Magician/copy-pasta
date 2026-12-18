// Turns pointer events on the Screen tab into actions. No DOM here: events go in, actions come out,
// and the timers are the caller's, so a test can run a whole gesture with fake ones.

export type Mode = 'trackpad' | 'touch'
export type Sample = { id: number; x: number; y: number; t: number }

export type Gesture =
  | { kind: 'tap'; x: number; y: number }
  | { kind: 'double'; x: number; y: number }
  | { kind: 'right'; x: number; y: number }
  // One finger moving the pointer, in screen pixels over dt milliseconds.
  | { kind: 'move'; dx: number; dy: number; dt: number }
  // One finger moving the picture itself, in touch mode.
  | { kind: 'pan'; dx: number; dy: number }
  | { kind: 'scroll'; dy: number; x: number; y: number }
  // A change of distance between two fingers as a factor, with the centre and how far it moved.
  | { kind: 'pinch'; factor: number; x: number; y: number; dx: number; dy: number }
  | { kind: 'drag-start'; x: number; y: number }
  | { kind: 'drag-move'; dx: number; dy: number; dt: number; x: number; y: number }
  | { kind: 'drag-end'; x: number; y: number }

type Schedule = (task: () => void, ms: number) => () => void

// A finger that moves less than this has not moved.
export const SLOP = 10
// A touch shorter than this is a tap.
export const TAP_MS = 300
// A second tap this soon after the first, and this near it, belongs with it.
export const DOUBLE_MS = 300
export const DOUBLE_DISTANCE = 40
// A second touch that stays down this long starts a drag.
export const HOLD_MS = 180
// A touch that stays still this long is a right click in touch mode.
export const LONG_MS = 500
// Two fingers that change their distance by this much are a pinch, not a scroll.
export const PINCH_PX = 12

type Finger = { x: number; y: number; sx: number; sy: number; t: number; st: number }

type Props = { schedule: Schedule; emit(gesture: Gesture): void; mode: Mode }

export type Recognizer = {
  down(sample: Sample): void
  move(sample: Sample): void
  up(sample: Sample): void
  // Gives up the gesture in progress, as when the browser takes the touch.
  cancel(): void
  setMode(mode: Mode): void
  // The next one-finger touch is a drag from where it starts.
  armDrag(): void
}

const centre = (fingers: Finger[]) => ({
  x: fingers.reduce((sum, f) => sum + f.x, 0) / fingers.length,
  y: fingers.reduce((sum, f) => sum + f.y, 0) / fingers.length,
})
const gap = (fingers: Finger[]) => {
  const [a, b] = fingers as [Finger, Finger]
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export function createRecognizer({ schedule, emit, mode: first }: Props): Recognizer {
  let mode = first
  const fingers = new Map<number, Finger>()
  // idle: nothing down. one, two: that many fingers. spent: a gesture ended or was too big; wait for every finger to lift.
  let phase: 'idle' | 'one' | 'two' | 'spent' = 'idle'
  let moved = false
  let second = false
  let dragging = false
  let armed = false
  let longPressed = false
  let pending: { x: number; y: number; cancel(): void } | undefined
  let firstAt = { x: 0, y: 0 }
  let dragAt = { x: 0, y: 0 }
  let cancelTimer: (() => void) | undefined
  let twoStart = { t: 0, gap: 0, x: 0, y: 0 }
  let twoMode: 'scroll' | 'pinch' | undefined
  let last = { gap: 0, x: 0, y: 0 }

  const stopTimer = () => {
    cancelTimer?.()
    cancelTimer = undefined
  }

  function flush() {
    const waiting = pending
    pending = undefined
    if (!waiting) return
    waiting.cancel()
    emit({ kind: 'tap', x: waiting.x, y: waiting.y })
  }

  function drop() {
    const waiting = pending
    pending = undefined
    waiting?.cancel()
  }

  function startDrag(x: number, y: number) {
    stopTimer()
    drop()
    dragging = true
    dragAt = { x, y }
    emit({ kind: 'drag-start', x, y })
  }

  function endDrag(x: number, y: number) {
    dragging = false
    emit({ kind: 'drag-end', x, y })
  }

  function down(sample: Sample) {
    const { id, x, y, t } = sample
    if (phase === 'spent') {
      fingers.set(id, { x, y, sx: x, sy: y, t, st: t })
      return
    }
    fingers.set(id, { x, y, sx: x, sy: y, t, st: t })
    if (fingers.size >= 3) {
      stopTimer()
      drop()
      phase = 'spent'
      return
    }
    if (fingers.size === 2) {
      stopTimer()
      if (dragging) {
        endDrag(x, y)
        phase = 'spent'
        return
      }
      flush()
      if (second) emit({ kind: 'tap', ...firstAt })
      second = false
      const both = [...fingers.values()]
      const c = centre(both)
      phase = 'two'
      twoMode = undefined
      twoStart = { t, gap: gap(both), ...c }
      last = { gap: twoStart.gap, ...c }
      return
    }
    phase = 'one'
    moved = false
    longPressed = false
    second = false
    if (armed) {
      armed = false
      startDrag(x, y)
      return
    }
    if (pending && Math.hypot(pending.x - x, pending.y - y) <= DOUBLE_DISTANCE) {
      firstAt = { x: pending.x, y: pending.y }
      drop()
      second = true
      if (mode === 'trackpad') {
        cancelTimer = schedule(() => {
          cancelTimer = undefined
          const finger = [...fingers.values()][0]
          if (phase === 'one' && finger && !dragging) startDrag(finger.x, finger.y)
        }, HOLD_MS)
      }
      return
    }
    flush()
    if (mode === 'touch') {
      cancelTimer = schedule(() => {
        cancelTimer = undefined
        const finger = [...fingers.values()][0]
        if (phase !== 'one' || moved || !finger) return
        longPressed = true
        emit({ kind: 'right', x: finger.x, y: finger.y })
      }, LONG_MS)
    }
  }

  function move(sample: Sample) {
    const finger = fingers.get(sample.id)
    if (!finger || phase === 'spent' || phase === 'idle') return
    const { x, y, t } = sample
    if (phase === 'one') {
      const dt = t - finger.t
      const dx = x - finger.x
      const dy = y - finger.y
      if (dragging) {
        finger.x = x
        finger.y = y
        finger.t = t
        dragAt = { x, y }
        emit({ kind: 'drag-move', dx, dy, dt, x, y })
        return
      }
      if (!moved) {
        if (Math.hypot(x - finger.sx, y - finger.sy) < SLOP) return
        moved = true
        stopTimer()
        if (second && mode === 'trackpad') {
          startDrag(finger.sx, finger.sy)
          finger.x = x
          finger.y = y
          finger.t = t
          dragAt = { x, y }
          emit({
            kind: 'drag-move',
            dx: x - finger.sx,
            dy: y - finger.sy,
            dt,
            x,
            y,
          })
          return
        }
        const fromX = finger.sx
        const fromY = finger.sy
        finger.x = x
        finger.y = y
        finger.t = t
        emit(
          mode === 'trackpad'
            ? { kind: 'move', dx: x - fromX, dy: y - fromY, dt }
            : { kind: 'pan', dx: x - fromX, dy: y - fromY },
        )
        return
      }
      finger.x = x
      finger.y = y
      finger.t = t
      emit(mode === 'trackpad' ? { kind: 'move', dx, dy, dt } : { kind: 'pan', dx, dy })
      return
    }
    finger.x = x
    finger.y = y
    finger.t = t
    const both = [...fingers.values()]
    const c = centre(both)
    const d = gap(both)
    if (!twoMode) {
      if (Math.abs(d - twoStart.gap) >= PINCH_PX) twoMode = 'pinch'
      else if (Math.hypot(c.x - twoStart.x, c.y - twoStart.y) >= SLOP) twoMode = 'scroll'
      else return
    }
    if (twoMode === 'scroll') {
      emit({ kind: 'scroll', dy: c.y - last.y, x: c.x, y: c.y })
    } else {
      emit({
        kind: 'pinch',
        factor: d / (last.gap || 1),
        x: c.x,
        y: c.y,
        dx: c.x - last.x,
        dy: c.y - last.y,
      })
    }
    last = { gap: d, ...c }
  }

  function up(sample: Sample) {
    const finger = fingers.get(sample.id)
    if (!finger) return
    fingers.delete(sample.id)
    const { x, y, t } = sample
    if (phase === 'spent' || phase === 'idle') {
      if (fingers.size === 0) phase = 'idle'
      return
    }
    if (phase === 'two') {
      if (!twoMode && t - twoStart.t <= TAP_MS)
        emit({ kind: 'right', x: twoStart.x, y: twoStart.y })
      phase = 'spent'
      return
    }
    stopTimer()
    phase = 'idle'
    if (dragging) {
      endDrag(x, y)
      return
    }
    if (longPressed || moved || t - finger.st > TAP_MS) {
      second = false
      return
    }
    if (second) {
      second = false
      emit({ kind: 'double', ...firstAt })
      return
    }
    const cancel = schedule(() => {
      pending = undefined
      emit({ kind: 'tap', x, y })
    }, DOUBLE_MS)
    pending = { x, y, cancel }
  }

  return {
    down,
    move,
    up,
    cancel() {
      stopTimer()
      drop()
      if (dragging) endDrag(dragAt.x, dragAt.y)
      fingers.clear()
      phase = 'idle'
      second = false
    },
    setMode(next) {
      drop()
      mode = next
    },
    armDrag() {
      armed = true
    },
  }
}
