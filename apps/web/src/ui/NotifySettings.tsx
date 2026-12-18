import type { PushKind, PushModes } from '@copy-pasta/protocol'
import { DEFAULT_MODES } from '@copy-pasta/protocol'
import { useEffect, useId, useState } from 'react'
import type { Connection } from '../net/connection.ts'
import type { BrowserPush } from '../net/push.ts'

const KINDS: [PushKind, string][] = [
  ['needs', 'Claude Code needs you'],
  ['done', 'Claude Code finished'],
  ['command', 'A command finished'],
]
const MODE_LABELS = { loud: 'Sound', quiet: 'Quiet', off: 'Off' } as const

type Props = { conn: Connection; push: BrowserPush | undefined }

// Notifications of this phone: on or off, and for each kind sound, quiet or off. The laptop keeps the choice.
export function NotifySettings({ conn, push }: Props) {
  const [key, setKey] = useState('')
  const [on, setOn] = useState(false)
  const [modes, setModes] = useState<PushModes>(DEFAULT_MODES)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const nameId = useId()

  useEffect(() => {
    let live = true
    conn
      .request((re) => ({ t: 'push.get', re }))
      .then(
        (answer) => {
          if (!live || answer.t !== 'push.info') return
          setKey(answer.key)
          setOn(answer.on)
          setModes(answer.modes)
        },
        () => {
          // Shown again the next time the app connects.
        },
      )
    return () => {
      live = false
    }
  }, [conn])

  async function turnOn(push: BrowserPush): Promise<void> {
    if ((await push.request()) !== 'granted') {
      setProblem('Notifications are blocked for this app. Allow them in the phone settings first.')
      return
    }
    const sub = await push.subscribe(key)
    await conn.request((re) => ({ t: 'push.set', re, sub, modes }))
    setOn(true)
  }

  async function turnOff(push: BrowserPush): Promise<void> {
    await conn.request((re) => ({ t: 'push.off', re }))
    await push.unsubscribe()
    setOn(false)
  }

  async function toggle(push: BrowserPush): Promise<void> {
    setBusy(true)
    setProblem(undefined)
    try {
      await (on ? turnOff(push) : turnOn(push))
    } catch {
      setProblem('Could not change notifications. Try again.')
    } finally {
      setBusy(false)
    }
  }

  async function choose(kind: PushKind, value: PushModes[PushKind]): Promise<void> {
    const next = { ...modes, [kind]: value }
    setModes(next)
    if (!on) return
    try {
      await conn.request((re) => ({ t: 'push.modes', re, modes: next }))
    } catch {
      setProblem('Could not save that choice. Try again.')
    }
  }

  return (
    <section className="group" aria-labelledby={nameId}>
      <h2 id={nameId} className="group-title">
        Notifications
      </h2>
      {!push?.supported() ? (
        <p className="group-note">
          This phone cannot show notifications here. On an iPhone, add the app to the home screen
          first.
        </p>
      ) : (
        <>
          <div className="list">
            <button
              type="button"
              className="list-row action"
              aria-pressed={on}
              disabled={busy || key === ''}
              onClick={() => void toggle(push)}
            >
              {on ? 'Turn notifications off' : 'Turn notifications on'}
            </button>
            {KINDS.map(([kind, label]) => (
              <label key={kind} className="list-row notify-kind">
                <span className="list-label">{label}</span>
                <select
                  value={modes[kind]}
                  onChange={(event) => void choose(kind, event.target.value as PushModes[PushKind])}
                >
                  {(Object.keys(MODE_LABELS) as (keyof typeof MODE_LABELS)[]).map((mode) => (
                    <option key={mode} value={mode}>
                      {MODE_LABELS[mode]}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          {problem && (
            <p className="group-note" role="alert">
              {problem}
            </p>
          )}
        </>
      )}
    </section>
  )
}
