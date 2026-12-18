import { fromBase64Url } from '@copy-pasta/protocol'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { Connection } from '../net/connection.ts'
import { errorText } from './errors.ts'
import type { Choice } from './monitors.ts'
import { joinParts, type Picture } from './screenShot.ts'

// Whether the page is on screen. The live view runs only while it is.
function subscribe(listener: () => void): () => void {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}
export function usePageVisible(): boolean {
  return useSyncExternalStore(subscribe, () => document.visibilityState !== 'hidden')
}

// Why the laptop ended a live view, in plain words. A reason this phone does not know gets a general one.
const ENDED: Record<string, string> = {
  idle: 'Live view stopped because the phone did not answer for two minutes.',
  desktop_locked: 'Live view stopped: the laptop is locked. Unlock it at the laptop.',
  no_desktop: 'Live view stopped: the laptop has no desktop to show.',
  no_monitor: 'Live view stopped: that monitor is not there any more. Pick another one.',
}
export const endedText = (reason: string): string =>
  ENDED[reason] ?? 'Live view stopped. Refresh to see the screen.'

type Props = {
  conn: Connection
  // Live view wanted: the tab and the page are on screen and the person has not turned it off.
  active: boolean
  monitor: Choice
  show(picture: Picture): void
  // The laptop ended it, or would not start it.
  ended(text: string): void
}

// Asks the laptop for frames while `active`, puts them together, and stops the stream when it is no longer wanted.
// The caller acknowledges a frame once it has shown it, so the laptop never gets far ahead.
export function useLive({ conn, active, monitor, show, ended }: Props): void {
  const latest = useRef({ monitor, show, ended })
  latest.current = { monitor, show, ended }
  const started = useRef<Choice>(null)

  useEffect(() => {
    if (!active) return
    const parts = new Map<number, Map<number, Uint8Array>>()
    const stop = conn.onMessage((message) => {
      if (message.t === 'live.part') {
        const mine = parts.get(message.frame) ?? new Map<number, Uint8Array>()
        mine.set(message.index, fromBase64Url(message.data))
        // Only the newest frame matters: older unfinished ones will not be finished.
        for (const frame of parts.keys()) if (frame < message.frame) parts.delete(frame)
        parts.set(message.frame, mine)
      } else if (message.t === 'live.image') {
        const mine = parts.get(message.frame) ?? new Map<number, Uint8Array>()
        parts.delete(message.frame)
        let blob: Blob
        try {
          blob = joinParts(mine, message.parts, message.bytes)
        } catch {
          // A frame that did not arrive whole is dropped; the next one replaces it. It still counts as answered.
          conn.send({ t: 'live.ack', frame: message.frame })
          return
        }
        latest.current.show({
          url: URL.createObjectURL(blob),
          width: message.width,
          height: message.height,
          at: Date.now(),
          frame: message.frame,
        })
      } else if (message.t === 'live.end') {
        latest.current.ended(endedText(message.reason))
      }
    })
    started.current = latest.current.monitor
    conn
      .request((re) => ({ t: 'live.start', re, monitor: latest.current.monitor }))
      .catch((error: unknown) => latest.current.ended(errorText(error)))
    return () => {
      stop()
      conn.request((re) => ({ t: 'live.stop', re })).catch(() => undefined)
    }
  }, [conn, active])

  // Another monitor while it runs: the laptop moves on without ending the view.
  useEffect(() => {
    if (!active || started.current === monitor) return
    started.current = monitor
    conn
      .request((re) => ({ t: 'live.start', re, monitor }))
      .catch((error: unknown) => latest.current.ended(errorText(error)))
  }, [conn, active, monitor])
}
