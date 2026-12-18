import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Connection } from '../net/connection.ts'
import {
  applyModifiers,
  CTRL_KEYS,
  isTerminalReport,
  KEY_ROW,
  LEAVE_SCROLLBACK,
  type Modifiers,
  NO_MODIFIERS,
  splitInput,
} from '../terminal/keys.ts'
import type { CreateTerminal, TerminalHandle } from '../terminal/xterm.ts'
import type { Viewport } from '../viewport.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { errorText } from './errors.ts'

const MODIFIER_KEYS: { name: 'Ctrl' | 'Alt' | 'Shift'; field: keyof Modifiers }[] = [
  { name: 'Ctrl', field: 'ctrl' },
  { name: 'Alt', field: 'alt' },
  { name: 'Shift', field: 'shift' },
]

const LETTERS_MS = 2000
const COPIED_MS = 3000
const CTRL_ONLY: Modifiers = { ...NO_MODIFIERS, ctrl: true }

// A tap on the toolbar must not move focus, so an open phone keyboard stays open.
const keepFocus = (event: { preventDefault(): void }) => event.preventDefault()

export type Target = { kind: 'new'; shell: 'zsh' | 'powershell' } | { kind: 'attach'; id: string }

type Props = {
  conn: Connection
  createTerminal: CreateTerminal
  viewport: Viewport
  clipboard: { readText(): Promise<string>; writeText(text: string): Promise<void> }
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
  const modifiers = useRef(NO_MODIFIERS)
  const pasting = useRef(false)
  const size = useRef({ cols: 0, rows: 0 })
  const attachedEpoch = useRef(snapshot.epoch)
  const [id, setId] = useState(idRef.current)
  const letterTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [held, setHeld] = useState(NO_MODIFIERS)
  const [letters, setLetters] = useState(false)
  const [ended, setEnded] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const selectingRef = useRef(false)
  const [copied, setCopied] = useState<number | undefined>()
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [problem, setProblem] = useState<string | undefined>()
  const [closing, setClosing] = useState(false)

  function setModifiers(next: Modifiers) {
    modifiers.current = next
    setHeld(next)
    handle.current?.takeNext(next.ctrl || next.alt || next.shift)
  }

  function hideLetters() {
    clearTimeout(letterTimer.current)
    setLetters(false)
  }

  // Claude Code wants Ctrl+C or Ctrl+D twice within a second, so the row outlives the tap that spent Ctrl.
  function showLetters() {
    clearTimeout(letterTimer.current)
    setLetters(true)
    letterTimer.current = setTimeout(() => setLetters(false), LETTERS_MS)
  }

  function sendInput(data: string, ctrlLetter = false) {
    const current = idRef.current
    if (!current) return
    let out = data
    if (!pasting.current && !isTerminalReport(data)) {
      out = applyModifiers(data, modifiers.current)
      setModifiers(NO_MODIFIERS)
      if (!ctrlLetter) hideLetters()
    }
    if (!isTerminalReport(data) && handle.current?.takeScrolled())
      conn.send({ t: 'term.input', id: current, data: LEAVE_SCROLLBACK })
    for (const piece of splitInput(out)) conn.send({ t: 'term.input', id: current, data: piece })
  }

  const send = useRef(sendInput)
  send.current = sendInput

  function press(data: string) {
    handle.current?.settle()
    sendInput(data)
  }

  function pressLetter(letter: string) {
    handle.current?.settle()
    setModifiers(CTRL_ONLY)
    sendInput(letter, true)
    showLetters()
  }

  function toggle(field: keyof Modifiers) {
    if (!modifiers.current[field]) handle.current?.settle()
    const next = { ...modifiers.current, [field]: !modifiers.current[field] }
    if (field !== 'ctrl') hideLetters()
    setModifiers(next)
    if (next[field]) handle.current?.focus()
  }

  useEffect(() => () => clearTimeout(letterTimer.current), [])
  useEffect(() => () => clearTimeout(copiedTimer.current), [])

  useEffect(() => {
    if (!element) return
    const terminal = createTerminal(element)
    handle.current = terminal
    terminal.setSelecting(selectingRef.current)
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

  function select(on: boolean) {
    selectingRef.current = on
    setSelecting(on)
    handle.current?.setSelecting(on)
  }

  async function copy() {
    const terminal = handle.current
    if (!terminal) return
    // The selection if there is one; otherwise the rows on screen, so a long line can be lifted in one tap.
    const text = terminal.selection() || terminal.screen()
    if (!text) {
      setProblem('There is nothing to copy yet.')
      return
    }
    try {
      await clipboard.writeText(text)
    } catch {
      setProblem('Could not copy. Allow clipboard access and try again.')
      return
    }
    setProblem(undefined)
    terminal.clearSelection()
    select(false)
    clearTimeout(copiedTimer.current)
    setCopied(text.length)
    copiedTimer.current = setTimeout(() => setCopied(undefined), COPIED_MS)
  }

  async function paste() {
    let text: string
    try {
      text = await clipboard.readText()
    } catch {
      setProblem('Could not read the clipboard. Allow pasting and try again.')
      return
    }
    // The terminal adds the bracketed-paste markers when the shell supports them; Ctrl must not touch the text.
    handle.current?.settle()
    hideLetters()
    pasting.current = true
    handle.current?.paste(text)
    pasting.current = false
    handle.current?.focus()
  }

  function leave() {
    if (idRef.current) conn.send({ t: 'term.detach', id: idRef.current })
    onLeave()
  }

  const showRow = letters || (held.ctrl && !held.alt && !held.shift)

  return (
    <section className="terminal">
      <div className="row">
        <button type="button" className="btn" onClick={leave}>
          Back
        </button>
        <button
          type="button"
          className="btn"
          aria-pressed={selecting}
          onClick={() => select(!selecting)}
        >
          Select
        </button>
        <button type="button" className="btn" onClick={() => void copy()}>
          Copy
        </button>
        {id && !ended && (
          <button type="button" className="btn danger" onClick={() => setClosing(true)}>
            Close this terminal
          </button>
        )}
      </div>
      {problem && <p role="alert">{problem}</p>}
      {ended && <p role="status">This session has ended.</p>}
      <div className="screen">
        <div ref={setElement} className="term" />
        {(selecting || copied !== undefined) && (
          <p className="hint" role="status">
            {selecting
              ? 'Drag over the text to select it, then tap Copy.'
              : `Copied ${copied} characters.`}
          </p>
        )}
      </div>
      <div
        role="toolbar"
        aria-label="Terminal keys"
        className="keys"
        onPointerDown={keepFocus}
        onMouseDown={keepFocus}
      >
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
        {MODIFIER_KEYS.map((key) => (
          <button
            key={key.name}
            type="button"
            className="btn key"
            aria-label={key.name}
            aria-pressed={held[key.field]}
            onClick={() => toggle(key.field)}
          >
            {key.name}
          </button>
        ))}
        {KEY_ROW.slice(2, 3).map((key) => (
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
        {showRow
          ? CTRL_KEYS.map((letter) => (
              <button
                key={letter}
                type="button"
                className="btn key"
                aria-label={`Ctrl+${letter}`}
                onClick={() => pressLetter(letter)}
              >
                {letter}
              </button>
            ))
          : KEY_ROW.slice(3).map((key) => (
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
        {!showRow && (
          <button type="button" className="btn key" aria-label="Paste" onClick={paste}>
            Paste
          </button>
        )}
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
