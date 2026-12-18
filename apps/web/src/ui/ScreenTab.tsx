import type { PhoneMessage } from '@copy-pasta/protocol'
import { type PointerEvent, useCallback, useEffect, useRef, useState } from 'react'
import type { Connection } from '../net/connection.ts'
import { errorText } from './errors.ts'
import { useLive, usePageVisible } from './liveView.ts'
import { MonitorPicker } from './MonitorPicker.tsx'
import { type Choice, loadChoice, type MonitorInfo, readMonitors, saveChoice } from './monitors.ts'
import { ScreenKeys } from './ScreenKeys.tsx'
import { ScreenText } from './ScreenText.tsx'
import { ScreenUnlock } from './ScreenUnlock.tsx'
import {
  type Gesture,
  isTap,
  type Picture,
  readScreen,
  scrollSteps,
  toPicture,
} from './screenShot.ts'

type Build = (re: string) => Extract<PhoneMessage, { re: string }>
type Notice = { error: boolean; text: string }
type Mode = 'click' | 'right' | 'drag' | 'scroll'

type Props = {
  conn: Connection
  visible: boolean
  // The stored id of the laptop in use, which the monitor choice is remembered under.
  laptopId: string
  schedule(task: () => void, ms: number): () => void
  // Set only when the laptop listed "input" and "open.path".
  canInput: boolean
  canOpen: boolean
  // Set only when the laptop listed "unlock".
  canUnlock: boolean
  // Set only when the laptop listed "screen.monitors" and "screen.live".
  canMonitors?: boolean
  canLive?: boolean
}

const MODES: [Mode, string][] = [
  ['click', 'Click'],
  ['right', 'Right click'],
  ['drag', 'Drag'],
  ['scroll', 'Scroll'],
]
const REFRESH_AFTER_MS = 400
const DOUBLE_TAP_MS = 300
const DOUBLE_TAP_DISTANCE = 30
const NONE = -1

export function ScreenTab({
  conn,
  visible,
  laptopId,
  schedule,
  canInput,
  canOpen,
  canUnlock,
  canMonitors = false,
  canLive = false,
}: Props) {
  const [picture, setPicture] = useState<Picture | undefined>()
  const [loading, setLoading] = useState(false)
  const [notice, setNotice] = useState<Notice | undefined>()
  const [mode, setMode] = useState<Mode>('click')
  const [zoom, setZoom] = useState(false)
  const [monitors, setMonitors] = useState<MonitorInfo[]>([])
  const [choice, setChoice] = useState<Choice>(null)
  // True once the monitor list is known, or at once for a laptop that has none to ask for.
  const [ready, setReady] = useState(!canMonitors)
  const [liveOn, setLiveOn] = useState(true)
  const pageVisible = usePageVisible()
  const choiceRef = useRef<Choice>(null)
  const acked = useRef<string | undefined>(undefined)
  const live = useRef(false)
  const image = useRef<HTMLImageElement>(null)
  const generation = useRef(0)
  const running = useRef(NONE)
  const again = useRef(false)
  const url = useRef<string | undefined>(undefined)
  const finger = useRef<{ x: number; y: number } | undefined>(undefined)
  const firstTap = useRef<{ x: number; y: number; cancel: () => void } | undefined>(undefined)
  const cancelRefresh = useRef<(() => void) | undefined>(undefined)

  const show = useCallback((next: Picture | undefined) => {
    if (url.current) URL.revokeObjectURL(url.current)
    url.current = next?.url
    setPicture(next)
  }, [])

  const liveWanted = canLive && liveOn && visible && pageVisible && ready
  live.current = liveWanted

  const refresh = useCallback(async () => {
    if (running.current !== NONE) {
      again.current = true
      return
    }
    const mine = generation.current
    running.current = mine
    setLoading(true)
    do {
      again.current = false
      try {
        const monitor = canMonitors ? (choiceRef.current ?? undefined) : undefined
        const next = await readScreen(conn, Date.now, undefined, monitor)
        if (mine === generation.current) {
          show(next)
          setNotice(undefined)
        } else URL.revokeObjectURL(next.url)
      } catch (error) {
        if (mine === generation.current) setNotice({ error: true, text: errorText(error) })
      }
    } while (again.current && mine === generation.current)
    if (running.current === mine) running.current = NONE
    if (mine === generation.current) setLoading(false)
  }, [conn, show, canMonitors])

  // The picture exists only while the tab is on screen and the phone is unlocked and connected.
  useEffect(() => {
    if (!visible) return
    let alive = true
    const begin = () => {
      if (!alive) return
      setReady(true)
      void refresh()
    }
    if (!canMonitors) begin()
    else {
      readMonitors(conn)
        .then(
          (list) => {
            if (!alive) return
            const picked = list.length > 1 ? loadChoice(laptopId, list.length) : null
            choiceRef.current = picked
            setMonitors(list.length > 1 ? list : [])
            setChoice(picked)
          },
          () => undefined,
        )
        .then(begin)
    }
    return () => {
      alive = false
      setReady(!canMonitors)
      generation.current += 1
      running.current = NONE
      cancelRefresh.current?.()
      firstTap.current?.cancel()
      firstTap.current = undefined
      finger.current = undefined
      show(undefined)
      setLoading(false)
      setNotice(undefined)
    }
  }, [visible, refresh, show, canMonitors, conn, laptopId])

  useLive({
    conn,
    active: liveWanted,
    monitor: choice,
    show,
    ended: (text) => {
      setLiveOn(false)
      setNotice({ error: true, text })
    },
  })

  const send = useCallback(
    async (build: Build, success?: string): Promise<boolean> => {
      try {
        const reply = await conn.request(build)
        if (reply.t !== 'ok') throw new Error('unexpected reply')
      } catch (error) {
        setNotice({ error: true, text: errorText(error) })
        return false
      }
      setNotice(success ? { error: false, text: success } : undefined)
      cancelRefresh.current?.()
      // The live view shows the result by itself.
      if (!live.current) cancelRefresh.current = schedule(() => void refresh(), REFRESH_AFTER_MS)
      return true
    },
    [conn, schedule, refresh],
  )

  function pointAt(x: number, y: number) {
    const box = image.current?.getBoundingClientRect()
    return box && picture ? toPicture({ x, y }, box, picture) : undefined
  }

  function gesture(g: Gesture) {
    const from = pointAt(g.x, g.y)
    if (!from) return
    if (mode === 'scroll') {
      const steps = scrollSteps(g.toY - g.y)
      if (steps !== 0) void send((re) => ({ t: 'input.scroll', re, ...from, steps }))
      return
    }
    if (!isTap(g)) {
      const to = pointAt(g.toX, g.toY)
      if (mode === 'drag' && to) {
        void send((re) => ({ t: 'input.drag', re, ...from, toX: to.x, toY: to.y }))
      }
      return
    }
    if (mode === 'drag') return
    if (mode === 'right') {
      void send((re) => ({ t: 'input.mouse', re, action: 'right', ...from }))
      return
    }
    const first = firstTap.current
    if (first && Math.hypot(first.x - from.x, first.y - from.y) < DOUBLE_TAP_DISTANCE) {
      first.cancel()
      firstTap.current = undefined
      void send((re) => ({ t: 'input.mouse', re, action: 'double', x: first.x, y: first.y }))
      return
    }
    first?.cancel()
    const cancel = schedule(() => {
      firstTap.current = undefined
      void send((re) => ({ t: 'input.mouse', re, action: 'click', ...from }))
    }, DOUBLE_TAP_MS)
    firstTap.current = { ...from, cancel }
  }

  function pick(next: Choice) {
    choiceRef.current = next
    setChoice(next)
    saveChoice(laptopId, next)
    // The live view moves by itself; a still picture is taken again.
    if (!live.current) void refresh()
  }

  // A frame of the live view counts as shown when the page has drawn it, or has failed to.
  function drawn() {
    // Frames are numbered again in a new live view, so the picture itself tells whether it was answered.
    if (picture?.frame === undefined || acked.current === picture.url) return
    acked.current = picture.url
    conn.send({ t: 'live.ack', frame: picture.frame })
  }

  function down(event: PointerEvent) {
    finger.current = { x: event.clientX, y: event.clientY }
  }

  function up(event: PointerEvent) {
    const start = finger.current
    finger.current = undefined
    if (start) gesture({ ...start, toX: event.clientX, toY: event.clientY })
  }

  const taken = picture
    ? new Date(picture.at).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : undefined

  return (
    <section className="tab">
      <div className="row">
        <button
          type="button"
          className="btn primary"
          disabled={loading}
          onClick={() => void refresh()}
        >
          {loading ? 'Loading' : 'Refresh'}
        </button>
        <button
          type="button"
          className="btn"
          aria-pressed={zoom}
          onClick={() => setZoom((now) => !now)}
        >
          Zoom 2x
        </button>
        {canLive && (
          <button
            type="button"
            className="btn"
            aria-pressed={liveOn}
            onClick={() => {
              setLiveOn((now) => !now)
              setNotice(undefined)
            }}
          >
            Live
          </button>
        )}
        <span className="hint desk-time">{taken ? `Taken ${taken}` : 'No picture yet'}</span>
      </div>
      {monitors.length > 1 && <MonitorPicker monitors={monitors} choice={choice} onPick={pick} />}
      {canInput && (
        <fieldset className="row desk-set">
          <legend className="visually-hidden">What a tap does</legend>
          {MODES.map(([name, label]) => (
            <button
              key={name}
              type="button"
              className="btn"
              aria-pressed={mode === name}
              onClick={() => setMode(name)}
            >
              {label}
            </button>
          ))}
        </fieldset>
      )}
      <section
        className={zoom ? 'desk-view desk-zoomed' : 'desk-view'}
        aria-label="Laptop screen"
        style={{
          ...(picture ? { aspectRatio: `${picture.width} / ${picture.height}` } : {}),
          touchAction: mode === 'click' || mode === 'right' ? 'pan-x pan-y' : 'none',
        }}
        onPointerDown={canInput ? down : undefined}
        onPointerUp={canInput ? up : undefined}
        onPointerCancel={() => {
          finger.current = undefined
        }}
      >
        {picture ? (
          <img
            ref={image}
            className="desk-img"
            src={picture.url}
            width={picture.width}
            height={picture.height}
            alt="The laptop screen"
            draggable={false}
            style={{ width: zoom ? '200%' : '100%' }}
            onLoad={drawn}
            onError={() => {
              drawn()
              setNotice({ error: true, text: 'The picture could not be shown. Refresh.' })
            }}
          />
        ) : (
          <p className="hint desk-empty">{loading ? 'Loading the screen' : 'Nothing to show'}</p>
        )}
      </section>
      <p className="desk-note" role={notice ? (notice.error ? 'alert' : 'status') : undefined}>
        {notice?.text}
      </p>
      {canUnlock && <ScreenUnlock send={send} />}
      {canInput && <ScreenKeys send={send} />}
      <ScreenText
        send={send}
        refuse={(text) => setNotice({ error: true, text })}
        canInput={canInput}
        canOpen={canOpen}
      />
    </section>
  )
}
