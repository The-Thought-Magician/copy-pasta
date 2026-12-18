import type { PhoneMessage } from '@copy-pasta/protocol'
import { MAX_TYPED, utf8 } from '@copy-pasta/protocol'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Connection } from '../net/connection.ts'
import { errorText } from './errors.ts'
import type { Mode } from './gestures.ts'
import { useLive, usePageVisible } from './liveView.ts'
import { active, type Held, type Mod, NONE_HELD, spend, tap } from './modifiers.ts'
import { type Choice, loadChoice, type MonitorInfo, readMonitors, saveChoice } from './monitors.ts'
import type { MenuItem } from './OverflowMenu.tsx'
import { ScreenBar } from './ScreenBar.tsx'
import { ScreenKeys } from './ScreenKeys.tsx'
import { ScreenOpen } from './ScreenOpen.tsx'
import { type Act, type PadHandle, ScreenPad } from './ScreenPad.tsx'
import { ScreenTip } from './ScreenTip.tsx'
import { loadMode, saveMode, saveTipSeen, tipSeen } from './screenPrefs.ts'
import { type Picture, readScreen } from './screenShot.ts'
import { asKey, type Edit } from './typing.ts'

type Build = (re: string) => Extract<PhoneMessage, { re: string }>
type Notice = { error: boolean; text: string }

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
  // Set only when the laptop listed "unlock.state": it can say whether it is locked.
  canLockState?: boolean
  // Set only when the laptop listed "screen.monitors" and "screen.live".
  canMonitors?: boolean
  canLive?: boolean
  // Set only when the laptop listed "input.mods": it can click with a key held.
  canMods?: boolean
}

const REFRESH_AFTER_MS = 400
const LOCK_LOOK_MS = 3000
const NONE = -1
const NO_MODS_NOTE = 'This laptop cannot click with a key held, so it was a plain click.'

export function ScreenTab({
  conn,
  visible,
  laptopId,
  schedule,
  canInput,
  canOpen,
  canUnlock,
  canLockState = false,
  canMonitors = false,
  canLive = false,
  canMods = false,
}: Props) {
  const [picture, setPicture] = useState<Picture | undefined>()
  const [loading, setLoading] = useState(false)
  const [notice, setNotice] = useState<Notice | undefined>()
  const [mode, setMode] = useState<Mode>(loadMode)
  const [zoomed, setZoomed] = useState(false)
  const [tip, setTip] = useState(() => canInput && !tipSeen())
  const [opening, setOpening] = useState(false)
  const [keyboard, setKeyboard] = useState(false)
  const [held, setHeld] = useState<Held>(NONE_HELD)
  const [monitors, setMonitors] = useState<MonitorInfo[]>([])
  const [choice, setChoice] = useState<Choice>(null)
  // True once the monitor list is known, or at once for a laptop that has none to ask for.
  const [ready, setReady] = useState(!canMonitors)
  const [liveOn, setLiveOn] = useState(true)
  // Whether the laptop is locked; undefined while it is not known, and then Unlock laptop shows.
  const [locked, setLocked] = useState<boolean | undefined>()
  const pageVisible = usePageVisible()
  const snapshot = useSyncExternalStore(conn.subscribe, conn.getSnapshot)
  const choiceRef = useRef<Choice>(null)
  const heldRef = useRef<Held>(NONE_HELD)
  const acked = useRef<string | undefined>(undefined)
  const live = useRef(false)
  const pad = useRef<PadHandle>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const generation = useRef(0)
  const running = useRef(NONE)
  const again = useRef(false)
  const url = useRef<string | undefined>(undefined)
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

  // The laptop is asked while the tab is on screen, so that Unlock laptop shows only on a locked laptop.
  const watchLock = canUnlock && canLockState && visible
  useEffect(() => {
    if (!watchLock) return
    let alive = true
    let cancel: (() => void) | undefined
    const look = () => {
      conn
        .request((re) => ({ t: 'desk.get', re }))
        .then(
          (reply) => {
            if (alive && reply.t === 'desk.state') setLocked(reply.locked)
          },
          () => undefined,
        )
        .then(() => {
          if (alive) cancel = schedule(look, LOCK_LOOK_MS)
        })
    }
    look()
    return () => {
      alive = false
      cancel?.()
      setLocked(undefined)
    }
  }, [watchLock, conn, schedule])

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

  function setHolds(next: Held) {
    heldRef.current = next
    setHeld(next)
  }

  // The modifiers that are on go with this one key or click; what was on for one key is then off.
  function takeMods(): Mod[] {
    const mods = active(heldRef.current)
    if (mods.length > 0) setHolds(spend(heldRef.current))
    return mods
  }

  function pressKey(key: string) {
    const mods = takeMods()
    void send((re) => ({ t: 'input.keys', re, key, mods }))
  }

  function edit({ backspaces, text }: Edit) {
    for (let n = 0; n < backspaces; n += 1) {
      void send((re) => ({ t: 'input.keys', re, key: 'backspace', mods: [] }))
    }
    if (text === '') return
    const key = asKey(text)
    if (key && active(heldRef.current).length > 0) {
      pressKey(key)
      return
    }
    if (utf8(text).length > MAX_TYPED) {
      setNotice({ error: true, text: 'Too long. The limit is 4 KB.' })
      return
    }
    void send((re) => ({ t: 'input.text', re, text }))
  }

  function act(what: Act) {
    if (what.kind === 'scroll') {
      void send((re) => ({ t: 'input.scroll', re, x: what.x, y: what.y, steps: what.steps }))
    } else if (what.kind === 'drag') {
      const { x, y, toX, toY } = what
      void send((re) => ({ t: 'input.drag', re, x, y, toX, toY }))
    } else {
      const { action, x, y } = what
      const mods = takeMods()
      if (mods.length > 0 && canMods) {
        void send((re) => ({ t: 'input.click', re, action, x, y, mods }))
      } else {
        void send(
          (re) => ({ t: 'input.mouse', re, action, x, y }),
          mods.length > 0 ? NO_MODS_NOTE : undefined,
        )
      }
    }
  }

  function pick(next: Choice) {
    choiceRef.current = next
    setChoice(next)
    saveChoice(laptopId, next)
    // The live view moves by itself; a still picture is taken again.
    if (!live.current) void refresh()
  }

  function changeMode() {
    const next = mode === 'trackpad' ? 'touch' : 'trackpad'
    setMode(next)
    saveMode(next)
  }

  function closeTip() {
    saveTipSeen()
    setTip(false)
  }

  function toggleKeyboard() {
    if (keyboard) field.current?.blur()
    else field.current?.focus()
  }

  // A frame of the live view counts as shown when the page has drawn it, or has failed to.
  function drawn() {
    // Frames are numbered again in a new live view, so the picture itself tells whether it was answered.
    if (picture?.frame === undefined || acked.current === picture.url) return
    acked.current = picture.url
    conn.send({ t: 'live.ack', frame: picture.frame })
  }

  const run = (command: Parameters<PadHandle['run']>[0]) => () => pad.current?.run(command)
  const items: MenuItem[] = [
    { label: 'Refresh', onSelect: () => void refresh(), disabled: loading },
    { label: 'Zoom reset', onSelect: run('zoomReset'), disabled: !zoomed },
    ...(canInput
      ? [
          { label: 'Zoom in', onSelect: run('zoomIn') },
          { label: 'Zoom out', onSelect: run('zoomOut'), disabled: !zoomed },
          {
            label: mode === 'trackpad' ? 'Use touch mode' : 'Use trackpad mode',
            onSelect: changeMode,
          },
          { label: 'Click at pointer', onSelect: run('click') },
          { label: 'Right click at pointer', onSelect: run('right') },
          { label: 'Scroll up', onSelect: run('scrollUp') },
          { label: 'Scroll down', onSelect: run('scrollDown') },
          { label: 'Start drag', onSelect: run('drag') },
          { label: 'Show tips', onSelect: () => setTip(true) },
        ]
      : []),
    ...(canOpen ? [{ label: 'Open a folder or file', onSelect: () => setOpening(true) }] : []),
    ...(canUnlock && locked !== false
      ? [
          {
            label: 'Unlock laptop',
            onSelect: () =>
              void send((re) => ({ t: 'desk.unlock', re }), 'The laptop is unlocked.').then(
                (done) => {
                  if (done) setLocked(false)
                },
              ),
          },
        ]
      : []),
  ]

  return (
    <section className="tab desk-tab">
      <ScreenBar
        canLive={canLive}
        live={liveOn}
        onLive={() => {
          setLiveOn((now) => !now)
          setNotice(undefined)
        }}
        monitors={monitors}
        choice={choice}
        onPick={pick}
        canKeyboard={canInput}
        keyboard={keyboard}
        onKeyboard={toggleKeyboard}
        items={items}
      />
      <div className="desk-body">
        <ScreenPad
          ref={pad}
          picture={picture}
          monitor={choice}
          mode={mode}
          schedule={schedule}
          onAct={act}
          onZoomed={setZoomed}
          onLoad={drawn}
          onError={() => {
            drawn()
            setNotice({ error: true, text: 'The picture could not be shown. Refresh.' })
          }}
          empty={
            <p className="hint desk-empty">{loading ? 'Loading the screen' : 'Nothing to show'}</p>
          }
        />
        {tip && <ScreenTip onClose={closeTip} />}
        {opening && (
          <ScreenOpen
            send={send}
            refuse={(text) => setNotice({ error: true, text })}
            onClose={() => setOpening(false)}
          />
        )}
        <p className="desk-note" role={notice ? (notice.error ? 'alert' : 'status') : undefined}>
          {notice?.text}
        </p>
      </div>
      {canInput && (
        <ScreenKeys
          fieldRef={field}
          held={held}
          winName={snapshot.system?.os === 'darwin' ? 'Cmd' : 'Win'}
          onTapMod={(mod) => setHolds(tap(heldRef.current, mod, Date.now()))}
          onKey={pressKey}
          onEdit={edit}
          onOpenChange={setKeyboard}
        />
      )}
    </section>
  )
}
