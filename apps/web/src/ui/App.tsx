import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Platform } from '../boot.ts'
import type { Camera } from '../camera.ts'
import type { IntentStore } from '../intent.ts'
import type { PairResult } from '../net/pairing.ts'
import type { Shared } from '../share.ts'
import type { Laptop } from '../storage.ts'
import { InstallGate } from './InstallGate.tsx'
import { PairScreen } from './PairScreen.tsx'
import { Session, type SessionServices } from './Session.tsx'

type Props = {
  standalone: boolean
  platform: Platform
  initialCode: string | undefined
  laptops: Laptop[]
  selectedId: string | undefined
  // What the phone's share menu left for the app, if anything.
  share: Shared | undefined
  now(): number
  // What a tap on a notification asked for; its laptop tag is handled here, the rest by the session.
  intent: IntentStore
  // The public tag of a laptop, as a push carries it.
  tagOf(laptop: Laptop): Promise<string>
  camera: Camera
  pair(text: string, onCode: (code: string) => void): { done: Promise<PairResult>; cancel(): void }
  loadLaptops(): Promise<{ laptops: Laptop[]; selected: string | undefined }>
  select(id: string): Promise<void>
  startSession(laptop: Laptop): Omit<SessionServices, 'onForget' | 'onAdd' | 'laptops' | 'share'>
  forget(id: string): Promise<void>
  clearShare(): Promise<void>
}

export function App(props: Props) {
  const [laptops, setLaptops] = useState(props.laptops)
  const [selectedId, setSelectedId] = useState(props.selectedId)
  const [adding, setAdding] = useState(false)
  const [inBrowser, setInBrowser] = useState(false)
  // Nothing can be sent without a laptop, so a share that arrives before pairing is dropped, and the user is told.
  const unpaired = props.laptops.length === 0
  const [shared, setShared] = useState(unpaired ? undefined : props.share)
  const [lostShare] = useState(unpaired && props.share !== undefined)
  const { startSession, forget, clearShare, intent, tagOf } = props
  const tapped = useSyncExternalStore(intent.subscribe, intent.get)?.laptop
  const latest = useRef(laptops)
  latest.current = laptops
  const running = adding ? undefined : selectedId
  // Keyed by the laptop's id, so a refreshed list does not restart the connection.
  const session = useMemo(() => {
    const laptop = latest.current.find((candidate) => candidate.id === running)
    return laptop && startSession(laptop)
  }, [running, startSession])

  useEffect(() => {
    if (lostShare) void clearShare()
  }, [lostShare, clearShare])

  useEffect(() => {
    session?.conn.start()
    return () => session?.conn.stop()
  }, [session])

  const { loadLaptops, select } = props
  const reload = useCallback(async () => {
    const loaded = await loadLaptops()
    setLaptops(loaded.laptops)
    setSelectedId(loaded.selected)
  }, [loadLaptops])

  // A tap on a notification opens the laptop that sent it, before anything else; an unknown tag changes nothing.
  useEffect(() => {
    if (!tapped) return
    let current = true
    void (async () => {
      for (const laptop of latest.current) {
        if ((await tagOf(laptop)) !== tapped) continue
        if (current && laptop.id !== selectedId) {
          await select(laptop.id)
          await reload()
        }
        break
      }
      intent.done('laptop')
    })()
    return () => {
      current = false
    }
  }, [tapped, selectedId, tagOf, select, reload, intent])

  if (session && selectedId) {
    const services: SessionServices = {
      ...session,
      // The question or terminal waits until the right laptop is open.
      intent: tapped ? undefined : session.intent,
      laptops: {
        choices: laptops.map((laptop, index) => ({
          id: laptop.id,
          name: laptop.host || `Laptop ${index + 1}`,
        })),
        selectedId,
        onSelect: (id) => void props.select(id).then(reload),
      },
      share: shared && {
        item: shared,
        now: props.now,
        onSent: () => void clearShare(),
        onClose: () => {
          setShared(undefined)
          void clearShare()
        },
      },
      onAdd: () => setAdding(true),
      onForget: () => {
        session.conn.stop()
        forget(selectedId).then(reload)
      },
    }
    return <Session key={selectedId} services={services} />
  }

  if (!props.standalone && !inBrowser && laptops.length === 0) {
    return <InstallGate platform={props.platform} onContinue={() => setInBrowser(true)} />
  }

  return (
    <PairScreen
      initialCode={props.initialCode}
      camera={props.camera}
      pair={props.pair}
      notice={lostShare ? 'Nothing was sent. Pair a laptop first, then share again.' : undefined}
      onCancel={adding ? () => setAdding(false) : undefined}
      onPaired={() => void reload().then(() => setAdding(false))}
    />
  )
}
