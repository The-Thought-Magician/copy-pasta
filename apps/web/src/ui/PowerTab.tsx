import type { PhoneMessage } from '@copy-pasta/protocol'
import { useId, useState, useSyncExternalStore } from 'react'
import { type Connection, ConnectionLostError } from '../net/connection.ts'
import { BottomSheet } from './BottomSheet.tsx'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { errorText } from './errors.ts'

type Action = Extract<PhoneMessage, { t: 'power' }>['action']

const ACTIONS: {
  action: Action
  label: string
  // Said in the sheet, under the label.
  about: string
  // The question in the confirm dialog; it names the laptop.
  ask(name: string): string
  effect: string
  offline: boolean
}[] = [
  {
    action: 'shutdown',
    label: 'Shut down',
    about: 'Turns the laptop off. Wake it at the laptop.',
    ask: (name) => `Shut down ${name}?`,
    effect: 'The laptop turns off. It must be woken by hand, at the laptop.',
    offline: true,
  },
  {
    action: 'restart',
    label: 'Restart',
    about: 'Back online in a minute or two.',
    ask: (name) => `Restart ${name}?`,
    effect: 'The laptop goes offline for a minute or two, then reconnects by itself.',
    offline: true,
  },
  {
    action: 'sleep',
    label: 'Sleep',
    about: 'Wakes on a key press at the laptop.',
    ask: (name) => `Put ${name} to sleep?`,
    effect: 'The laptop goes offline. It must be woken by hand, at the laptop.',
    offline: true,
  },
  {
    action: 'hibernate',
    label: 'Hibernate',
    about: 'Saves your work and turns off. Wake it at the laptop.',
    ask: (name) => `Hibernate ${name}?`,
    effect: 'The laptop saves its work and turns off. It must be woken by hand, at the laptop.',
    offline: true,
  },
  {
    action: 'lock',
    label: 'Lock screen',
    about: 'Locks the screen. Terminals and transfers keep running.',
    ask: (name) => `Lock the screen of ${name}?`,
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

const RED: Action[] = ['shutdown', 'restart']

// One row in More that opens a sheet with the power actions of the laptop; each asks before it acts.
export function PowerTab({ conn }: { conn: Connection }) {
  const headingId = useId()
  const { system, host } = useSyncExternalStore(conn.subscribe, conn.getSnapshot)
  const name = host || 'this laptop'
  const choices = ACTIONS.filter((choice) => !system || system.power.includes(choice.action)).map(
    (choice) => {
      if (choice.action !== 'lock' || system?.os === 'wsl' || !system) return choice
      return { ...choice, effect: system.os === 'darwin' ? MAC_LOCK.effect : OTHER_LOCK }
    },
  )
  const [open, setOpen] = useState(false)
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
    <section className="group" aria-labelledby={headingId}>
      <h2 id={headingId} className="group-title">
        Power
      </h2>
      <div className="list">
        <button
          type="button"
          className="list-row"
          disabled={busy}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <span className="list-label">Power…</span>
          <span className="list-chevron" aria-hidden="true">
            ›
          </span>
        </button>
      </div>
      {notice && (
        <p className="group-note" role={notice.error ? 'alert' : 'status'}>
          {notice.text}
        </p>
      )}
      {open && (
        <BottomSheet title={`Power — ${name}`} onClose={() => setOpen(false)}>
          <div className="list">
            {choices.map((choice) => (
              <button
                key={choice.action}
                type="button"
                className={`list-row${RED.includes(choice.action) ? ' danger' : ''}`}
                onClick={() => {
                  setOpen(false)
                  setAsking(choice)
                }}
              >
                <span className="list-label">
                  {choice.label}
                  <span className="list-detail">{choice.about}</span>
                </span>
              </button>
            ))}
          </div>
        </BottomSheet>
      )}
      {asking && (
        <ConfirmDialog
          title={asking.ask(name)}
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
