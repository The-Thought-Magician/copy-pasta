import { useState, useSyncExternalStore } from 'react'
import type { Connection, Terminal } from '../net/connection.ts'
import type { CreateTerminal } from '../terminal/xterm.ts'
import type { Viewport } from '../viewport.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { type Target, TerminalView } from './TerminalView.tsx'

type Props = {
  conn: Connection
  createTerminal: CreateTerminal
  viewport: Viewport
  clipboard: { readText(): Promise<string> }
  visible: boolean
}

const NAMES = { zsh: 'zsh', powershell: 'PowerShell' } as const

export function TerminalTab({ conn, createTerminal, viewport, clipboard, visible }: Props) {
  const snapshot = useSyncExternalStore(conn.subscribe, conn.getSnapshot)
  const [target, setTarget] = useState<Target | undefined>()
  const [closing, setClosing] = useState<Terminal | undefined>()

  if (target) {
    return (
      <TerminalView
        conn={conn}
        createTerminal={createTerminal}
        viewport={viewport}
        clipboard={clipboard}
        target={target}
        visible={visible}
        onLeave={() => setTarget(undefined)}
      />
    )
  }

  return (
    <section className="tab">
      <h2>Terminal</h2>
      <div className="row">
        <button
          type="button"
          className="btn primary"
          onClick={() => setTarget({ kind: 'new', shell: 'zsh' })}
        >
          New zsh
        </button>
        <button
          type="button"
          className="btn primary"
          onClick={() => setTarget({ kind: 'new', shell: 'powershell' })}
        >
          New PowerShell
        </button>
      </div>
      {snapshot.terms.length === 0 ? (
        <p>No terminals are running.</p>
      ) : (
        <ul className="sessions">
          {snapshot.terms.map((term, index) => {
            const name = `${NAMES[term.shell]} ${index + 1}`
            return (
              <li key={term.id} className="row">
                <button
                  type="button"
                  className="btn"
                  aria-label={`Open ${name}`}
                  onClick={() => setTarget({ kind: 'attach', id: term.id })}
                >
                  Open {name}
                </button>
                <button
                  type="button"
                  className="btn danger"
                  aria-label={`Close ${name}`}
                  onClick={() => setClosing(term)}
                >
                  Close
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {closing && (
        <ConfirmDialog
          title="Close this terminal?"
          confirmLabel="Close terminal"
          onConfirm={() => {
            conn.send({ t: 'term.kill', id: closing.id })
            setClosing(undefined)
          }}
          onCancel={() => setClosing(undefined)}
        >
          Programs running in it stop. This cannot be undone.
        </ConfirmDialog>
      )}
    </section>
  )
}
