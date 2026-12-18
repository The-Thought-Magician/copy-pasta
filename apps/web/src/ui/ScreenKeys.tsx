import type { PhoneMessage } from '@copy-pasta/protocol'
import { useState } from 'react'

type Modifier = 'ctrl' | 'alt' | 'shift' | 'win'
type Build = (re: string) => Extract<PhoneMessage, { re: string }>

const MODIFIERS: [Modifier, string][] = [
  ['ctrl', 'Ctrl'],
  ['alt', 'Alt'],
  ['shift', 'Shift'],
  ['win', 'Win'],
]

const QUICK: [string, string][] = [
  ['enter', 'Enter'],
  ['esc', 'Esc'],
  ['tab', 'Tab'],
  ['backspace', 'Backspace'],
  ['delete', 'Delete'],
  ['up', 'Up'],
  ['down', 'Down'],
  ['left', 'Left'],
  ['right', 'Right'],
  ['home', 'Home'],
  ['end', 'End'],
  ['pageup', 'Page Up'],
  ['pagedown', 'Page Down'],
  ['win', 'Win key'],
  ...Array.from({ length: 12 }, (_, n): [string, string] => [`f${n + 1}`, `F${n + 1}`]),
]

const CHARS = [...'abcdefghijklmnopqrstuvwxyz0123456789']

type Props = { send(build: Build): Promise<boolean> }

// Keys and combinations. A modifier stays down, like on the terminal keys, until the next key goes out.
export function ScreenKeys({ send }: Props) {
  const [mods, setMods] = useState<Modifier[]>([])
  const [char, setChar] = useState('c')

  function toggle(mod: Modifier) {
    setMods((now) => (now.includes(mod) ? now.filter((m) => m !== mod) : [...now, mod]))
  }

  async function press(key: string) {
    const held = MODIFIERS.map(([mod]) => mod).filter((mod) => mods.includes(mod))
    setMods([])
    await send((re) => ({ t: 'input.keys', re, key, mods: held }))
  }

  const held = MODIFIERS.filter(([mod]) => mods.includes(mod)).map(([, label]) => label)

  return (
    <>
      <h2>Keys</h2>
      <div className="desk-grid">
        {QUICK.map(([key, label]) => (
          <button key={key} type="button" className="btn desk-key" onClick={() => void press(key)}>
            {label}
          </button>
        ))}
      </div>
      <h2>Key combination</h2>
      <fieldset className="desk-grid desk-set">
        <legend className="visually-hidden">Keys to hold</legend>
        {MODIFIERS.map(([mod, label]) => (
          <button
            key={mod}
            type="button"
            className="btn desk-key"
            aria-pressed={mods.includes(mod)}
            onClick={() => toggle(mod)}
          >
            {label}
          </button>
        ))}
      </fieldset>
      <div className="row">
        <label htmlFor="desk-char">Then this key</label>
        <select id="desk-char" value={char} onChange={(event) => setChar(event.target.value)}>
          {CHARS.map((one) => (
            <option key={one} value={one}>
              {one.toUpperCase()}
            </option>
          ))}
        </select>
        <button type="button" className="btn primary" onClick={() => void press(char)}>
          Press {[...held, char.toUpperCase()].join('+')}
        </button>
      </div>
      <p className="hint">
        Tap Ctrl, Alt, Shift or Win first, then a key above or here. They apply once.
      </p>
    </>
  )
}
