import type { AgentMessage } from '@copy-pasta/protocol'
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Connection } from '../net/connection.ts'

export type LaptopInfo = Pick<Extract<AgentMessage, { t: 'status.info' }>, 'battery' | 'uptime'>

const POLL_MS = 60_000
const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export function describeStatus({ battery, uptime }: LaptopInfo): string {
  const up =
    uptime >= DAY
      ? `up ${Math.floor(uptime / DAY)} d`
      : uptime >= HOUR
        ? `up ${Math.floor(uptime / HOUR)} h`
        : `up ${Math.max(1, Math.floor(uptime / MINUTE))} min`
  const power = battery ? [`${battery.percent}%`, ...(battery.charging ? ['charging'] : [])] : []
  return [...power, up].join(' · ')
}

function subscribeVisibility(listener: () => void): () => void {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}

const isVisible = () => document.visibilityState === 'visible'

// Asks the laptop for its status when the app is connected, open and visible, then every minute.
// It asks only when the laptop listed "status", because an older laptop would end the session on the request.
export function useLaptopStatus(
  conn: Connection,
  listed: boolean,
  connected: boolean,
  schedule: (task: () => void, ms: number) => () => void,
): LaptopInfo | undefined {
  const [info, setInfo] = useState<LaptopInfo | undefined>()
  const visible = useSyncExternalStore(subscribeVisibility, isVisible)
  const active = listed && connected

  useEffect(() => {
    if (!active) setInfo(undefined)
  }, [active])

  useEffect(() => {
    if (!active || !visible) return
    let live = true
    let cancel: (() => void) | undefined
    async function poll(): Promise<void> {
      try {
        const reply = await conn.request((re) => ({ t: 'status.get', re }))
        if (live && reply.t === 'status.info') {
          setInfo({ battery: reply.battery, uptime: reply.uptime })
        }
      } catch {
        // Keep what is shown. The next poll tries again.
      }
      if (live) cancel = schedule(() => void poll(), POLL_MS)
    }
    void poll()
    return () => {
      live = false
      cancel?.()
    }
  }, [active, visible, conn, schedule])

  return info
}
