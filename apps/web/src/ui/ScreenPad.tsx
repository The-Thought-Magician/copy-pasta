import {
  type PointerEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { createRecognizer, type Gesture, type Mode, type Recognizer } from './gestures.ts'
import { type Picture, toPicture } from './screenShot.ts'
import {
  CENTRE,
  clampView,
  fit,
  follow,
  fromPixels,
  HOME,
  movePointer,
  type Pointer,
  panBy,
  type Size,
  takeNotches,
  toPixels,
  type View,
  zoomAt,
} from './trackpad.ts'

export type Act =
  | { kind: 'mouse'; action: 'click' | 'right' | 'double'; x: number; y: number }
  | { kind: 'scroll'; x: number; y: number; steps: number }
  | { kind: 'drag'; x: number; y: number; toX: number; toY: number }

export type PadCommand =
  'click' | 'right' | 'scrollUp' | 'scrollDown' | 'drag' | 'zoomIn' | 'zoomOut' | 'zoomReset'
export type PadHandle = { run(command: PadCommand): void }

type Props = {
  picture: Picture | undefined
  // Another monitor is another picture: the pointer goes back to its middle and the zoom is undone.
  monitor: number | null
  mode: Mode
  schedule(task: () => void, ms: number): () => void
  onAct(act: Act): void
  // Whether the picture is zoomed in, for the menu.
  onZoomed(zoomed: boolean): void
  onLoad(): void
  onError(): void
  // Shown where the picture goes while there is none.
  empty: ReactNode
  ref?: Ref<PadHandle>
}

// A contact wider than this is a palm, not a finger.
const PALM_PX = 80
const BUTTON_NOTCHES = 5
const ZOOM_STEP = 1.5
// A drag that ends less than this far from where it began is not sent.
const MIN_DRAG_PX = 3
const NO_AREA: Size = { width: 0, height: 0 }

// The picture of the laptop screen with the finger gestures on it. The pointer is a share of the picture,
// so it keeps its place when a new picture of another size arrives.
export function ScreenPad({
  picture,
  monitor,
  mode,
  schedule,
  onAct,
  onZoomed,
  onLoad,
  onError,
  empty,
  ref,
}: Props) {
  const pad = useRef<HTMLElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const [area, setArea] = useState<Size>(NO_AREA)
  const [view, setView] = useState<View>(HOME)
  const [pointer, setPointer] = useState<Pointer>(CENTRE)
  const [dragging, setDragging] = useState(false)
  const base = picture ? fit(area, picture) : NO_AREA
  const now = clampView(view, area, base)
  const state = useRef({ view: now, pointer, area, base, picture, mode, acc: 0 })
  state.current = { ...state.current, view: now, pointer, area, base, picture, mode }
  const drag = useRef<{ x: number; y: number } | undefined>(undefined)
  const act = useRef(onAct)
  act.current = onAct
  const recognizer = useRef<Recognizer | undefined>(undefined)

  const setV = useCallback(
    (next: View) => {
      state.current.view = next
      setView(next)
      onZoomed(next.scale > 1)
    },
    [onZoomed],
  )
  const setP = useCallback((next: Pointer) => {
    state.current.pointer = next
    setPointer(next)
  }, [])

  // The pixel a gesture means: where the pointer is on the trackpad, where the finger is on the screen in touch mode.
  function target(at: { x: number; y: number }): { x: number; y: number } | undefined {
    const s = state.current
    const shown = s.picture as Picture
    if (s.mode === 'trackpad') return toPixels(s.pointer, shown)
    const box = (image.current as HTMLImageElement).getBoundingClientRect()
    const found = toPicture(at, box, shown)
    if (found) setP(fromPixels(found.x, found.y, shown))
    return found
  }

  function movePointerBy(dx: number, dy: number, dt: number) {
    const s = state.current
    const shown = { width: s.base.width * s.view.scale, height: s.base.height * s.view.scale }
    const next = movePointer(s.pointer, dx, dy, dt, shown)
    setP(next)
    setV(follow(s.view, next, s.area, s.base))
  }

  function handle(g: Gesture) {
    const s = state.current
    switch (g.kind) {
      case 'move':
        movePointerBy(g.dx, g.dy, g.dt)
        break
      case 'pan':
        setV(panBy(s.view, g.dx, g.dy, s.area, s.base))
        break
      case 'tap':
      case 'double':
      case 'right': {
        const at = target(g)
        if (at) act.current({ kind: 'mouse', action: g.kind === 'tap' ? 'click' : g.kind, ...at })
        break
      }
      case 'scroll': {
        s.acc += g.dy
        const { steps, rest } = takeNotches(s.acc)
        s.acc = rest
        const at = steps === 0 ? undefined : target(g)
        if (at) act.current({ kind: 'scroll', ...at, steps })
        break
      }
      case 'pinch': {
        const box = (pad.current as HTMLElement).getBoundingClientRect()
        const around = { x: g.x - (box.left + box.width / 2), y: g.y - (box.top + box.height / 2) }
        setV(panBy(zoomAt(s.view, g.factor, around, s.area, s.base), g.dx, g.dy, s.area, s.base))
        break
      }
      case 'drag-start':
        drag.current = target(g)
        setDragging(true)
        break
      case 'drag-move':
        if (s.mode === 'trackpad') movePointerBy(g.dx, g.dy, g.dt)
        break
      case 'drag-end': {
        const from = drag.current
        drag.current = undefined
        setDragging(false)
        const to = target(g)
        if (from && to && Math.hypot(to.x - from.x, to.y - from.y) >= MIN_DRAG_PX) {
          act.current({ kind: 'drag', ...from, toX: to.x, toY: to.y })
        }
        break
      }
    }
  }
  const latest = useRef(handle)
  latest.current = handle

  if (!recognizer.current) {
    recognizer.current = createRecognizer({
      schedule,
      mode,
      emit: (g) => latest.current(g),
    })
  }
  const rec = recognizer.current

  useEffect(() => rec.setMode(mode), [rec, mode])
  useEffect(() => () => rec.cancel(), [rec])
  useEffect(() => {
    setP(CENTRE)
    setV(HOME)
    // `monitor` is the whole reason to run this.
    void monitor
  }, [monitor, setP, setV])
  // A picture that is gone takes its zoom with it; the pointer keeps its share.
  const gone = !picture
  useEffect(() => {
    if (!gone) return
    rec.cancel()
    setV(HOME)
  }, [gone, setV, rec])

  useLayoutEffect(() => {
    const element = pad.current as HTMLDivElement
    const measure = () => {
      const box = element.getBoundingClientRect()
      setArea((was) =>
        was.width === box.width && was.height === box.height
          ? was
          : { width: box.width, height: box.height },
      )
    }
    measure()
    if (typeof ResizeObserver !== 'function') return
    const watcher = new ResizeObserver(measure)
    watcher.observe(element)
    return () => watcher.disconnect()
  }, [])

  // Safari zooms the whole page on a pinch unless it is told not to.
  useEffect(() => {
    const element = pad.current as HTMLDivElement
    const stop = (event: Event) => event.preventDefault()
    element.addEventListener('gesturestart', stop)
    element.addEventListener('gesturechange', stop)
    return () => {
      element.removeEventListener('gesturestart', stop)
      element.removeEventListener('gesturechange', stop)
    }
  }, [])

  useImperativeHandle(ref, () => ({
    run(command) {
      const s = state.current
      if (!s.picture) return
      const at = toPixels(s.pointer, s.picture)
      const zoom = (factor: number) => {
        const next = zoomAt(s.view, factor, { x: 0, y: 0 }, s.area, s.base)
        setV(s.mode === 'trackpad' ? follow(next, s.pointer, s.area, s.base) : next)
      }
      switch (command) {
        case 'click':
        case 'right':
          act.current({ kind: 'mouse', action: command, ...at })
          break
        case 'scrollUp':
          act.current({ kind: 'scroll', ...at, steps: BUTTON_NOTCHES })
          break
        case 'scrollDown':
          act.current({ kind: 'scroll', ...at, steps: -BUTTON_NOTCHES })
          break
        case 'drag':
          rec.armDrag()
          break
        case 'zoomIn':
          zoom(ZOOM_STEP)
          break
        case 'zoomOut':
          zoom(1 / ZOOM_STEP)
          break
        case 'zoomReset':
          setV(HOME)
          break
      }
    },
  }))

  const sample = (event: PointerEvent) => ({
    id: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    t: event.timeStamp,
  })

  return (
    <section
      ref={pad}
      aria-label="Laptop screen"
      className="desk-pad"
      onPointerDown={(event) => {
        if (!picture) return
        if (event.pointerType === 'touch' && (event.width > PALM_PX || event.height > PALM_PX))
          return
        try {
          pad.current?.setPointerCapture(event.pointerId)
        } catch {
          // A touch that is already over cannot be captured; its events still arrive.
        }
        rec.down(sample(event))
      }}
      onPointerMove={(event) => rec.move(sample(event))}
      onPointerUp={(event) => {
        rec.up(sample(event))
        state.current.acc = 0
      }}
      onPointerCancel={() => {
        rec.cancel()
        state.current.acc = 0
      }}
    >
      {picture ? (
        <div
          className="desk-stage"
          style={{
            width: base.width,
            height: base.height,
            transform: `translate(${now.x}px, ${now.y}px) scale(${now.scale})`,
          }}
        >
          <img
            ref={image}
            className="desk-img"
            src={picture.url}
            width={picture.width}
            height={picture.height}
            alt="The laptop screen"
            draggable={false}
            onLoad={onLoad}
            onError={onError}
          />
          {mode === 'trackpad' && (
            <span
              className={dragging ? 'desk-pointer desk-pointer-down' : 'desk-pointer'}
              aria-hidden="true"
              style={{
                left: `${pointer.fx * 100}%`,
                top: `${pointer.fy * 100}%`,
                transform: `scale(${1 / now.scale})`,
              }}
            />
          )}
        </div>
      ) : (
        empty
      )}
    </section>
  )
}
