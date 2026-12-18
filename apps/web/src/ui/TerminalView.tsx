import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Connection } from '../net/connection.ts'
import type { SavedCommand } from '../storage.ts'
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
import { SavedCommands } from './SavedCommands.tsx'
import { TerminalText } from './TerminalText.tsx'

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

export type CommandStore = {
  load(): Promise<SavedCommand[]>
  save(commands: SavedCommand[]): Promise<void>
}

export type Target = { kind: 'new'; shell: 'zsh' | 'powershell' } | { kind: 'attach'; id: string }

type Props = {
  conn: Connection
  createTerminal: CreateTerminal
  viewport: Viewport
  clipboard: { readText(): Promise<string>; writeText(text: string): Promise<void> }
  // The saved commands of the laptop this terminal belongs to.
  commands: CommandStore
  target: Target
  visible: boolean
  onLeave(): void
}

export function TerminalView({
  conn,
  createTerminal,
  viewport,
  clipboard,
  commands,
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
  // The text view holds terminal text, so it lives in memory only and is dropped when the phone locks or leaves.
  const [text, setText] = useState<string | undefined>()
  const [loadingText, setLoadingText] = useState(false)
  const [textCopied, setTextCopied] = useState<number | undefined>()
  const [textProblem, setTextProblem] = useState<string | undefined>()
  const textRound = useRef(0)
  const [saved, setSaved] = useState<SavedCommand[]>([])
  const [commandsOpen, setCommandsOpen] = useState(false)
  const [commandsProblem, setCommandsProblem] = useState<string | undefined>()
  const reading = text !== undefined
  const hasTermText = snapshot.features?.includes('term.text') === true
  const hasTyped = snapshot.features?.includes('term.typed') === true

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
  const tap = useRef(copyLine)
  tap.current = copyLine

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

  const dropText = useCallback(() => {
    textRound.current += 1
    setText(undefined)
    setLoadingText(false)
    setTextCopied(undefined)
    setTextProblem(undefined)
  }, [])

  useEffect(() => {
    if (!visible || snapshot.status !== 'connected') dropText()
  }, [visible, snapshot.status, dropText])

  useEffect(() => {
    if (!element) return
    const terminal = createTerminal(element)
    handle.current = terminal
    terminal.setSelecting(selectingRef.current)
    if (target.kind === 'attach') terminal.markScrolled()
    const off = terminal.onData((data) => send.current(data))
    const offTap = terminal.onTap((row) => void tap.current(row))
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
      offTap()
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
    // The terminal is hidden while the text shows, and a hidden element has no size to fit.
    if (!visible || reading) return
    const refit = () => {
      const next = handle.current?.fit()
      const current = idRef.current
      if (!next || (next.cols === size.current.cols && next.rows === size.current.rows)) return
      size.current = next
      if (current) conn.send({ t: 'term.resize', id: current, cols: next.cols, rows: next.rows })
    }
    refit()
    const unsubscribe = viewport.subscribe(refit)
    // The room around the terminal also changes without a viewport event, when the tab bar comes and goes.
    const watcher = typeof ResizeObserver === 'function' ? new ResizeObserver(refit) : undefined
    if (element) watcher?.observe(element)
    return () => {
      unsubscribe()
      watcher?.disconnect()
    }
  }, [conn, viewport, visible, reading, element])

  function select(on: boolean) {
    selectingRef.current = on
    setSelecting(on)
    handle.current?.setSelecting(on)
  }

  async function copyText(value: string) {
    try {
      await clipboard.writeText(value)
    } catch {
      setProblem('Could not copy. Allow clipboard access and try again.')
      return
    }
    setProblem(undefined)
    handle.current?.clearSelection()
    select(false)
    clearTimeout(copiedTimer.current)
    setCopied(value.length)
    copiedTimer.current = setTimeout(() => setCopied(undefined), COPIED_MS)
  }

  async function copy() {
    const terminal = handle.current
    // The selection if there is one; otherwise the rows on screen, so a long line can be lifted in one tap.
    const value = terminal?.selection() || terminal?.screen()
    if (!value) {
      setProblem('There is nothing to copy yet.')
      return
    }
    await copyText(value)
  }

  // A tap on a row asks the laptop for the whole line, which may run past the screen. If it cannot say, the row as drawn is copied.
  async function copyLine(row: number) {
    const current = idRef.current
    if (!hasTermText || !current) return
    let line: string
    try {
      const reply = await conn.request((re) => ({ t: 'term.line', re, id: current, row }))
      if (reply.t !== 'term.text') throw new Error('unexpected reply')
      line = reply.text
    } catch {
      line = handle.current?.row(row) ?? ''
    }
    if (!line) {
      setProblem('That line is empty.')
      return
    }
    await copyText(line)
  }

  async function showText(current: string) {
    const mine = textRound.current
    setLoadingText(true)
    setProblem(undefined)
    try {
      const reply = await conn.request((re) => ({ t: 'term.read', re, id: current }))
      if (reply.t !== 'term.text') throw new Error('unexpected reply')
      if (mine === textRound.current) setText(reply.text)
    } catch (error) {
      if (mine === textRound.current) setProblem(errorText(error))
    } finally {
      if (mine === textRound.current) setLoadingText(false)
    }
  }

  async function copyAll() {
    if (!text) {
      setTextProblem('There is nothing to copy yet.')
      return
    }
    try {
      await clipboard.writeText(text)
    } catch {
      setTextProblem('Could not copy. Select the text and copy it by hand.')
      return
    }
    setTextProblem(undefined)
    setTextCopied(text.length)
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

  function openCommands() {
    setCommandsProblem(undefined)
    setCommandsOpen(true)
    commands.load().then(setSaved, () => setCommandsProblem('Could not read the saved commands.'))
  }

  function changeCommands(next: SavedCommand[]) {
    setSaved(next)
    setCommandsProblem(undefined)
    commands.save(next).catch(() => setCommandsProblem('Could not save the commands.'))
  }

  // The text goes in like a paste, so a shell that wants bracketed paste gets it; Enter follows as its own key.
  function typeCommand(command: SavedCommand) {
    const current = idRef.current
    setCommandsOpen(false)
    if (!current) return
    handle.current?.settle()
    hideLetters()
    pasting.current = true
    handle.current?.paste(command.text)
    pasting.current = false
    setModifiers(NO_MODIFIERS)
    if (command.enter) sendInput('\r')
    if (hasTyped) conn.send({ t: 'term.typed', id: current, length: command.text.length })
    handle.current?.focus()
  }

  function leave() {
    if (idRef.current) conn.send({ t: 'term.detach', id: idRef.current })
    onLeave()
  }

  const showRow = letters || (held.ctrl && !held.alt && !held.shift)

  return (
    <section className="terminal">
      {text !== undefined && (
        <TerminalText
          text={text}
          copied={textCopied}
          problem={textProblem}
          onCopyAll={() => void copyAll()}
          onBack={dropText}
        />
      )}
      <div className="row" hidden={reading}>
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
        {hasTermText && id && !ended && (
          <button
            type="button"
            className="btn"
            disabled={loadingText}
            onClick={() => void showText(id)}
          >
            {loadingText ? 'Loading text' : 'Text'}
          </button>
        )}
        {id && !ended && (
          <button type="button" className="btn" onClick={openCommands}>
            Commands
          </button>
        )}
        {id && !ended && (
          <button type="button" className="btn danger" onClick={() => setClosing(true)}>
            Close this terminal
          </button>
        )}
      </div>
      {problem && !reading && <p role="alert">{problem}</p>}
      {ended && !reading && <p role="status">This session has ended.</p>}
      <div className="screen" hidden={reading}>
        <div ref={setElement} className="term" />
        {(selecting || copied !== undefined) && (
          <p className="term-note" role="status">
            {selecting
              ? hasTermText
                ? 'Tap a line to copy it, or drag over text to select it, then tap Copy.'
                : 'Drag over the text to select it, then tap Copy.'
              : `Copied ${copied} characters.`}
          </p>
        )}
      </div>
      <div
        role="toolbar"
        aria-label="Terminal keys"
        className="keys"
        hidden={reading}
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
      {commandsOpen && (
        <SavedCommands
          commands={saved}
          onChange={changeCommands}
          onUse={typeCommand}
          onClose={() => setCommandsOpen(false)}
          problem={commandsProblem}
        />
      )}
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
