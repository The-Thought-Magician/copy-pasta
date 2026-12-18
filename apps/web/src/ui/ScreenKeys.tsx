import { type RefObject, useRef, useState } from 'react'
import { ModKey } from './ModKey.tsx'
import { type Held, MODS, type Mod } from './modifiers.ts'
import { diffInput, type Edit, MARK, readField } from './typing.ts'

type Props = {
  fieldRef: RefObject<HTMLTextAreaElement | null>
  held: Held
  // Win on Windows, Cmd on a Mac.
  winName: string
  onTapMod(mod: Mod): void
  // A named key, such as enter or f5, with whatever modifiers are on.
  onKey(key: string): void
  // What typing on the phone keyboard changed.
  onEdit(edit: Edit): void
  onOpenChange(open: boolean): void
}

const PLAIN: [string, string][] = [
  ['esc', 'Esc'],
  ['tab', 'Tab'],
]
const ARROWS: [string, string][] = [
  ['left', '←'],
  ['down', '↓'],
  ['up', '↑'],
  ['right', '→'],
]
const ARROW_NAMES: Record<string, string> = {
  left: 'Left',
  down: 'Down',
  up: 'Up',
  right: 'Right',
}
const LABELS = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', win: 'Win' } as const
const FUNCTION_KEYS = Array.from({ length: 12 }, (_, n) => `f${n + 1}`)

// A tap on the key row must not move focus, so the phone keyboard stays open.
const keepFocus = (event: { preventDefault(): void }) => event.preventDefault()

// A field that opens the phone keyboard, and the keys it lacks above it: Esc, Tab, modifiers, arrows, Enter, Backspace.
export function ScreenKeys({
  fieldRef,
  held,
  winName,
  onTapMod,
  onKey,
  onEdit,
  onOpenChange,
}: Props) {
  const [open, setOpen] = useState(false)
  const [functions, setFunctions] = useState(false)
  const sent = useRef('')
  const composing = useRef(false)

  function reset() {
    sent.current = ''
    ;(fieldRef.current as HTMLTextAreaElement).value = MARK
  }

  function change(next: boolean) {
    setOpen(next)
    onOpenChange(next)
  }

  function typed(field: HTMLTextAreaElement) {
    const { body, marker } = readField(field.value)
    const edit = diffInput(sent.current, body)
    // A Backspace past everything typed deletes the marker: that is one more key for the laptop.
    onEdit({ backspaces: edit.backspaces + (marker ? 0 : 1), text: edit.text })
    sent.current = body
    if (!composing.current) reset()
    else if (!marker) field.value = MARK + body
  }

  return (
    <>
      <textarea
        ref={fieldRef}
        className="desk-field"
        aria-label="Type on the laptop"
        defaultValue={MARK}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        onFocus={(event) => {
          // New text goes after the marker.
          const { length } = event.currentTarget.value
          event.currentTarget.setSelectionRange(length, length)
          change(true)
        }}
        onBlur={() => {
          reset()
          change(false)
        }}
        onCompositionStart={() => {
          composing.current = true
        }}
        onCompositionEnd={() => {
          composing.current = false
          reset()
        }}
        onInput={(event) => typed(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            onKey('enter')
          }
        }}
      />
      {open && (
        <div
          role="toolbar"
          aria-label="Keys"
          className="desk-keys"
          onPointerDown={keepFocus}
          onMouseDown={keepFocus}
        >
          {PLAIN.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="btn key"
              aria-label={label}
              onClick={() => onKey(key)}
            >
              {label}
            </button>
          ))}
          {MODS.map((name) => (
            <ModKey
              key={name}
              name={name === 'win' ? winName : LABELS[name]}
              hold={held[name].hold}
              onTap={() => onTapMod(name)}
            />
          ))}
          {ARROWS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="btn key"
              aria-label={ARROW_NAMES[key]}
              onClick={() => onKey(key)}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className="btn key"
            aria-label="Enter"
            onClick={() => onKey('enter')}
          >
            Enter
          </button>
          <button
            type="button"
            className="btn key"
            aria-label="Backspace"
            onClick={() => onKey('backspace')}
          >
            ⌫
          </button>
          <button
            type="button"
            className="btn key"
            aria-pressed={functions}
            onClick={() => setFunctions((now) => !now)}
          >
            Fn
          </button>
          {functions &&
            FUNCTION_KEYS.map((key) => (
              <button
                key={key}
                type="button"
                className="btn key"
                aria-label={key.toUpperCase()}
                onClick={() => onKey(key)}
              >
                {key.toUpperCase()}
              </button>
            ))}
        </div>
      )}
    </>
  )
}
