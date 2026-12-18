import type { AgentMessage } from '@copy-pasta/protocol'
import type { Connection } from '../net/connection.ts'

export type MonitorInfo = Extract<AgentMessage, { t: 'mon.list' }>['monitors'][number]

// Asks which monitors the laptop has.
export async function readMonitors(conn: Connection): Promise<MonitorInfo[]> {
  const reply = await conn.request((re) => ({ t: 'mon.get', re }))
  if (reply.t !== 'mon.list') throw new Error('unexpected reply')
  return reply.monitors
}

// The monitor the person picked, remembered for each laptop on this phone. null is all of them.
export type Choice = number | null
const KEY = 'copy-pasta:monitor:'

function store(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

export function loadChoice(host: string, count: number): Choice {
  let saved: string | null | undefined
  try {
    saved = store()?.getItem(KEY + host)
  } catch {
    return null
  }
  const number = Number(saved)
  // A monitor that is not there any more is the same as all of them.
  return Number.isInteger(number) && number >= 1 && number <= count ? number : null
}

export function saveChoice(host: string, choice: Choice): void {
  try {
    if (choice === null) store()?.removeItem(KEY + host)
    else store()?.setItem(KEY + host, String(choice))
  } catch {
    // A phone that cannot keep it just asks again next time.
  }
}
