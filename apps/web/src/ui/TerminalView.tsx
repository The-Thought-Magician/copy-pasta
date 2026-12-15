import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Connection } from '../net/connection.ts'
import {
  applyCtrl,
  isMouseReport,
  KEY_ROW,
  LEAVE_SCROLLBACK,
  splitInput,
} from '../terminal/keys.ts'
import type { CreateTerminal, TerminalHandle } from '../terminal/xterm.ts'
import type { Viewport } from '../viewport.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { errorText } from './errors.ts'

export type Target = { kind: 'new'; shell: 'zsh' | 'powershell' } | { kind: 'attach'; id: string }

type Props = {
  conn: Connection
  createTerminal: CreateTerminal
  viewport: Viewport
  clipboard: { readText(): Promise<string> }
  target: Target
  visible: boolean
  onLeave(): void
}

export function TerminalView({
  conn,
  createTerminal,
  viewport,
  clipboard,
  target,
  visible,
  onLeave,
}: Props) {
  const snapshot = useSyncExternalStore(conn.subscribe, conn.getSnapshot)
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const handle = useRef<TerminalHandle | undefined>(undefined)
  const idRef = useRef<string | undefined>(target.kind === 'attach' ? target.id : undefined)
  const ctrlRef = useRef(false)
  const pasting = useRef(false)
  const size = useRef({ cols: 0, rows: 0 })
  const attachedEpoch = useRef(snapshot.epoch)
  const [id, setId] = useState(idRef.current)
  const [ctrl, setCtrl] = useState(false)
  const [ended, setEnded] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const [closing, setClosing] = useState(false)

  function sendInput(data: string) {
    const current = idRef.current
    if (!current) return
    let out = data
    if (!pasting.current && ctrlRef.current) {
      out = applyCtrl(data)
      ctrlRef.current = false
      setCtrl(false)
    }
    if (!isMouseReport(data) && handle.current?.takeScrolled())
      conn.send({ t: 'term.input', id: current, data: LEAVE_SCROLLBACK })
    for (const piece of splitInput(out)) conn.send({ t: 'term.input', id: current, data: piece })
  }

  const send = useRef(sendInput)
  send.current = sendInput

  function press(data: string) {
    sendInput(data)
    handle.current?.focus()
  }

  useEffect(() => {
    if (!element) return
    const terminal = createTerminal(element)
    handle.current = terminal
    if (target.kind === 'attach') terminal.markScrolled()
    const off = terminal.onData((data) => send.current(data))
    size.current = terminal.fit()
    const { cols, rows } = size.current
    const start =
      target.kind === 'new'
        ? conn
            .request((re) => ({ t: 'term.open', re, shell: target.shell, cols, rows }))
            .then((reply) => {
              if (reply.t !== 'term.opened') throw new Error('unexpected reply')
              idRef.current = reply.id
              setId(reply.id)
            })
        : conn.request((re) => ({ t: 'term.attach', re, id: target.id, cols, rows }))
    start.catch((error: unknown) => setProblem(errorText(error)))
    return () => {
      off()
      terminal.dispose()
      handle.current = undefined
    }
  }, [conn, createTerminal, target, element])

  useEffect(
    () =>
      conn.onMessage((message) => {
        if (message.t === 'term.output' && message.id === idRef.current) {
          void handle.current?.write(message.data)
        } else if (message.t === 'term.exit' && message.id === idRef.current) {
          idRef.current = undefined
          setEnded(true)
        }
      }),
    [conn],
  )

  useEffect(() => {
    if (!id || snapshot.status !== 'connected' || attachedEpoch.current === snapshot.epoch) return
    attachedEpoch.current = snapshot.epoch
    handle.current?.markScrolled()
    const { cols, rows } = size.current
    conn
      .request((re) => ({ t: 'term.attach', re, id, cols, rows }))
      .then(() => setProblem(undefined))
      .catch((error: unknown) => setProblem(errorText(error)))
  }, [conn, id, snapshot.status, snapshot.epoch])

  useEffect(() => {
    if (!visible) return
    const refit = () => {
      const next = handle.current?.fit()
      const current = idRef.current
      if (!next || (next.cols === size.current.cols && next.rows === size.current.rows)) return
      size.current = next
      if (current) conn.send({ t: 'term.resize', id: current, cols: next.cols, rows: next.rows })
    }
    refit()
    return viewport.subscribe(refit)
  }, [conn, viewport, visible])

  async function paste() {
    let text: string
    try {
      text = await clipboard.readText()
    } catch {
      setProblem('Could not read the clipboard. Allow pasting and try again.')
      return
    }
    // The terminal adds the bracketed-paste markers when the shell supports them; Ctrl must not touch the text.
    pasting.current = true
    handle.current?.paste(text)
    pasting.current = false
    handle.current?.focus()
  }

  function leave() {
    if (idRef.current) conn.send({ t: 'term.detach', id: idRef.current })
    onLeave()
  }

  return (
    <section className="terminal">
      <div className="row">
        <button type="button" className="btn" onClick={leave}>
          Back
        </button>
        {id && !ended && (
          <button type="button" className="btn danger" onClick={() => setClosing(true)}>
            Close this terminal
          </button>
        )}
      </div>
      {problem && <p role="alert">{problem}</p>}
      {ended && <p role="status">This session has ended.</p>}
      <div ref={setElement} className="term" />
      <div role="toolbar" aria-label="Terminal keys" className="keys">
        {KEY_ROW.slice(0, 2).map((key) => (
          <button
            key={key.name}
            type="button"
            className="btn key"
            aria-label={key.name}
            onClick={() => press(key.send)}
          >
            {key.label}
          </button>
        ))}
        <button
          type="button"
          className="btn key"
          aria-label="Ctrl"
          aria-pressed={ctrl}
          onClick={() => {
            ctrlRef.current = !ctrlRef.current
            setCtrl(ctrlRef.current)
          }}
        >
          Ctrl
        </button>
        {KEY_ROW.slice(2).map((key) => (
          <button
            key={key.name}
            type="button"
            className="btn key"
            aria-label={key.name}
            onClick={() => press(key.send)}
          >
            {key.label}
          </button>
        ))}
        <button type="button" className="btn key" aria-label="Paste" onClick={paste}>
          Paste
        </button>
      </div>
      {closing && id && (
        <ConfirmDialog
          title="Close this terminal?"
          confirmLabel="Close terminal"
          onConfirm={() => {
            conn.send({ t: 'term.kill', id })
            onLeave()
          }}
          onCancel={() => setClosing(false)}
        >
          Programs running in it stop. This cannot be undone.
        </ConfirmDialog>
      )}
    </section>
  )
}
