import { isPath, MAX_PATH, MAX_TYPED, type PhoneMessage, utf8 } from '@copy-pasta/protocol'
import { useId, useState } from 'react'

type Build = (re: string) => Extract<PhoneMessage, { re: string }>
type Props = {
  send(build: Build, success: string): Promise<boolean>
  refuse(text: string): void
  canInput: boolean
  canOpen: boolean
}

const PLACES = [
  ['documents', 'Documents'],
  ['downloads', 'Downloads'],
  ['desktop', 'Desktop'],
  ['home', 'Home folder'],
] as const

const PATH_HELP =
  'Give the whole path, such as C:\\Users\\me\\Documents or /home/me. Network paths that start with two slashes are not accepted.'

// The text to type and the folder or file to open, each with its own field.
export function ScreenText({ send, refuse, canInput, canOpen }: Props) {
  const [text, setText] = useState('')
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const textId = useId()
  const pathId = useId()

  async function typeText() {
    if (utf8(text).length > MAX_TYPED) {
      refuse('Too long. The limit is 4 KB.')
      return
    }
    setBusy(true)
    if (await send((re) => ({ t: 'input.text', re, text }), 'Typed on the laptop.')) setText('')
    setBusy(false)
  }

  async function openPath() {
    const wanted = path.trim()
    if (wanted.length > MAX_PATH || !isPath(wanted)) {
      refuse(PATH_HELP)
      return
    }
    setBusy(true)
    if (await send((re) => ({ t: 'open.path', re, path: wanted }), 'Opened on the laptop.'))
      setPath('')
    setBusy(false)
  }

  async function openPlace(place: (typeof PLACES)[number][0]) {
    setBusy(true)
    await send((re) => ({ t: 'open.place', re, place }), 'Opened on the laptop.')
    setBusy(false)
  }

  return (
    <>
      {canInput && (
        <>
          <h2>Type</h2>
          <div className="field">
            <label htmlFor={textId}>Text to type</label>
            <input
              id={textId}
              type="text"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </div>
          <button
            type="button"
            className="btn block"
            disabled={busy || text === ''}
            onClick={() => void typeText()}
          >
            Type
          </button>
        </>
      )}
      {canOpen && (
        <>
          <h2>Open a folder or file</h2>
          <div className="row">
            {PLACES.map(([place, label]) => (
              <button
                key={place}
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void openPlace(place)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="field">
            <label htmlFor={pathId}>Path to open</label>
            <input
              id={pathId}
              type="text"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="C:\Users\me or /home/me"
              value={path}
              onChange={(event) => setPath(event.target.value)}
            />
          </div>
          <button
            type="button"
            className="btn block"
            disabled={busy || path.trim() === ''}
            onClick={() => void openPath()}
          >
            Open path
          </button>
        </>
      )}
    </>
  )
}
