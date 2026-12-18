import type { PhoneMessage } from '@copy-pasta/protocol'
import { useId, useState, useSyncExternalStore } from 'react'
import { type Connection, ConnectionLostError } from '../net/connection.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { errorText } from './errors.ts'

type Action = Extract<PhoneMessage, { t: 'power' }>['action']

const ACTIONS: {
  action: Action
  label: string
  title: string
  effect: string
  offline: boolean
}[] = [
  {
    action: 'shutdown',
    label: 'Shut down',
    title: 'Shut down the laptop?',
    effect:
      'The laptop turns off. It must be woken by hand, at the laptop, before you can use it again.',
    offline: true,
  },
  {
    action: 'restart',
    label: 'Restart',
    title: 'Restart the laptop?',
    effect:
      'The laptop goes offline for a minute or two while it restarts. It reconnects by itself.',
    offline: true,
  },
  {
    action: 'sleep',
    label: 'Sleep',
    title: 'Put the laptop to sleep?',
    effect: 'The laptop goes offline. It must be woken by hand, at the laptop.',
    offline: true,
  },
  {
    action: 'hibernate',
    label: 'Hibernate',
    title: 'Hibernate the laptop?',
    effect: 'The laptop saves its session and turns off. It must be woken by hand, at the laptop.',
    offline: true,
  },
  {
    action: 'lock',
    label: 'Lock screen',
    title: 'Lock the laptop screen?',
    effect: 'The Windows screen locks. Terminals and transfers keep running.',
    offline: false,
  },
]

// A Mac has no public call that locks at once, so the laptop turns the display off instead.
const MAC_LOCK = {
  effect:
    'The laptop screen turns off. It locks only if macOS asks for the password straight away. Terminals and transfers keep running.',
  done: 'The laptop screen was turned off.',
}
const OTHER_LOCK = 'The laptop screen locks. Terminals and transfers keep running.'

type Notice = { error: boolean; text: string }

export function PowerTab({ conn }: { conn: Connection }) {
  const headingId = useId()
  const { system } = useSyncExternalStore(conn.subscribe, conn.getSnapshot)
  const choices = ACTIONS.filter((choice) => !system || system.power.includes(choice.action)).map(
    (choice) => {
      if (choice.action !== 'lock' || system?.os === 'wsl' || !system) return choice
      return { ...choice, effect: system.os === 'darwin' ? MAC_LOCK.effect : OTHER_LOCK }
    },
  )
  const [asking, setAsking] = useState<(typeof ACTIONS)[number] | undefined>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | undefined>()

  async function run(choice: (typeof ACTIONS)[number]) {
    setAsking(undefined)
    setBusy(true)
    setNotice(undefined)
    try {
      await conn.request((re) => ({ t: 'power', re, action: choice.action }))
      setNotice({
        error: false,
        text: choice.offline
          ? 'Sent. The laptop will go offline now.'
          : system?.os === 'darwin'
            ? MAC_LOCK.done
            : 'The laptop screen is locked.',
      })
    } catch (error) {
      if (choice.offline && error instanceof ConnectionLostError) {
        setNotice({ error: false, text: 'The laptop went offline, as expected.' })
      } else {
        setNotice({ error: true, text: errorText(error) })
      }
    }
    setBusy(false)
  }

  return (
    <section className="more-group" aria-labelledby={headingId}>
      <h2 id={headingId}>Power</h2>
      <div className="more-actions">
        {choices.map((choice) => (
          <button
            key={choice.action}
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => setAsking(choice)}
          >
            {choice.label}
          </button>
        ))}
      </div>
      {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
      {asking && (
        <ConfirmDialog
          title={asking.title}
          confirmLabel={asking.label}
          onConfirm={() => run(asking)}
          onCancel={() => setAsking(undefined)}
        >
          {asking.effect}
        </ConfirmDialog>
      )}
    </section>
  )
}
