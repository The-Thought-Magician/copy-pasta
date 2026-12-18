import type { Ask } from '@copy-pasta/protocol'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { IntentStore } from '../intent.ts'
import type { Connection } from '../net/connection.ts'

export type Asks = {
  // Every question waiting on the laptop, including the ones put off with Later.
  all: Ask[]
  // The questions the sheet shows now; the first is the one on screen.
  shown: Ask[]
  pinnedChoice: 'allow' | 'deny' | undefined
  notice: string | undefined
  setNotice(text: string | undefined): void
  later(id: string): void
  // Bring the put-off questions back and show the sheet.
  review(): void
  // Show the sheet on one question, as a tap on its row does.
  open(id: string): void
}

// The permission questions Claude Code is waiting on, read from the laptop after unlock.
// A tap on a notification only chooses which question the sheet shows first; it sends nothing.
export function useAsks(conn: Connection, intent: IntentStore, enabled: boolean): Asks {
  const wanted = useSyncExternalStore(intent.subscribe, intent.get)
  const [asks, setAsks] = useState<Ask[]>([])
  const [loaded, setLoaded] = useState(false)
  const [notice, setNotice] = useState<string | undefined>()
  // Questions the owner put off; they stay on the laptop until they time out.
  const [put, setPut] = useState<string[]>([])
  const [pinned, setPinned] = useState<{ id: string; choice: 'allow' | 'deny' | undefined }>()

  useEffect(() => {
    if (!enabled) {
      setAsks([])
      setLoaded(false)
      return
    }
    const off = conn.onMessage((message) => {
      if (message.t === 'ask.new') {
        setAsks((now) => [...now.filter((ask) => ask.id !== message.ask.id), message.ask])
      } else if (message.t === 'ask.gone') {
        setAsks((now) => now.filter((ask) => ask.id !== message.id))
      }
    })
    let live = true
    conn
      .request((re) => ({ t: 'ask.get', re }))
      .then(
        (answer) => {
          if (!live || answer.t !== 'ask.list') return
          setAsks((now) => [
            ...answer.asks,
            ...now.filter((ask) => !answer.asks.some((known) => known.id === ask.id)),
          ])
          setLoaded(true)
        },
        () => {
          // The list is asked for again at the next connection.
        },
      )
    return () => {
      live = false
      off()
    }
  }, [conn, enabled])

  // A tap on the notification, or on Approve or Deny in it, only opens the sheet on that request.
  // The owner reads it and taps; nothing is sent, and no passkey prompt starts, before that.
  const latest = useRef({ asks, intent })
  latest.current = { asks, intent }
  useEffect(() => {
    if (!wanted?.ask || !loaded) return
    const { ask: id, answer: choice } = wanted
    const now = latest.current
    now.intent.done('ask')
    if (!now.asks.some((ask) => ask.id === id)) {
      setNotice('That request is no longer waiting.')
      return
    }
    setPut((ids) => ids.filter((known) => known !== id))
    setPinned({ id, choice })
  }, [wanted, loaded])

  const shown = asks
    .filter((ask) => !put.includes(ask.id))
    .sort((one, two) => Number(two.id === pinned?.id) - Number(one.id === pinned?.id))
  const first = shown[0]
  return {
    all: asks,
    shown,
    pinnedChoice: first && pinned?.id === first.id ? pinned.choice : undefined,
    notice,
    setNotice,
    later: (id) => setPut((ids) => [...ids, id]),
    review: () => {
      setPut([])
      setPinned(undefined)
    },
    open: (id) => {
      setPut([])
      setPinned({ id, choice: undefined })
    },
  }
}
