import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Connection, Terminal } from '../net/connection.ts'
import type { CreateTerminal } from '../terminal/xterm.ts'
import type { Viewport } from '../viewport.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { EmptyState } from './EmptyState.tsx'
import { type CommandStore, type Target, TerminalView } from './TerminalView.tsx'
import { useTermOwners } from './termOwners.ts'

type Props = {
  conn: Connection
  createTerminal: CreateTerminal
  viewport: Viewport
  clipboard: { readText(): Promise<string>; writeText(text: string): Promise<void> }
  commands: CommandStore
  // The selected laptop's stored id, which its terminal font size is kept under.
  laptopId?: string | undefined
  visible: boolean
  // A terminal to open, from a tap on a notification. Told back when it has been handled.
  openId?: string | undefined
  onOpened?: (() => void) | undefined
}

const ALL_SHELLS = ['zsh', 'powershell']

export function TerminalTab({
  conn,
  createTerminal,
  viewport,
  clipboard,
  commands,
  laptopId,
  visible,
  openId,
  onOpened,
}: Props) {
  const snapshot = useSyncExternalStore(conn.subscribe, conn.getSnapshot)
  const [target, setTarget] = useState<Target | undefined>()
  const [closing, setClosing] = useState<Terminal | undefined>()
  const { system } = snapshot
  const owners = useTermOwners(conn, snapshot)
  const shells = system?.shells ?? ALL_SHELLS
  const available = (['zsh', 'powershell'] as const).filter((shell) => shells.includes(shell))
  const first = available[0]

  useEffect(() => {
    if (!openId || snapshot.status !== 'connected') return
    if (snapshot.terms.some((term) => term.id === openId)) setTarget({ kind: 'attach', id: openId })
    onOpened?.()
  }, [openId, snapshot.status, snapshot.terms, onOpened])
  // The wire name 'zsh' stands for the Unix shell, which on Linux and macOS may be bash.
  const names = { zsh: system && system.os !== 'wsl' ? 'shell' : 'zsh', powershell: 'PowerShell' }

  if (target) {
    return (
      <TerminalView
        conn={conn}
        createTerminal={createTerminal}
        viewport={viewport}
        clipboard={clipboard}
        commands={commands}
        laptopId={laptopId}
        target={target}
        visible={visible}
        onLeave={() => setTarget(undefined)}
      />
    )
  }

  return (
    <section className="tab">
      <div className="row">
        {available.map((shell) => (
          <button
            key={shell}
            type="button"
            className="btn primary"
            onClick={() => setTarget({ kind: 'new', shell })}
          >
            New {names[shell]}
          </button>
        ))}
      </div>
      {shells.length === 0 && <p>This laptop has no shell the app can start.</p>}
      {snapshot.terms.length === 0 ? (
        <EmptyState why="No terminals open.">
          {first && (
            <button
              type="button"
              className="btn primary"
              onClick={() => setTarget({ kind: 'new', shell: first })}
            >
              Open terminal
            </button>
          )}
        </EmptyState>
      ) : (
        <ul className="sessions">
          {snapshot.terms.map((term, index) => {
            const name = `${names[term.shell]} ${index + 1}`
            return (
              <li key={term.id} className="row">
                {owners && (
                  <p className="term-owner">
                    {name} · opened by {owners.get(term.id) ?? 'unknown'}
                  </p>
                )}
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
