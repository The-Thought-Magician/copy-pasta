import { MAX_URL, parseLink } from '@copy-pasta/protocol'
import { useId, useState } from 'react'
import type { Connection } from '../net/connection.ts'
import { errorText } from './errors.ts'

type Notice = { error: boolean; text: string }

const REFUSED =
  'Only web links that start with http:// or https:// can be opened, and without a user name or password.'

export function OpenLink({ conn }: { conn: Connection }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | undefined>()
  const inputId = useId()

  async function open() {
    const text = url.trim()
    const href = parseLink(text)
    if (href === undefined) {
      const long = text.length > MAX_URL
      setNotice({
        error: true,
        text: long ? `Too long. The limit is ${MAX_URL} characters.` : REFUSED,
      })
      return
    }
    setBusy(true)
    try {
      const reply = await conn.request((re) => ({ t: 'link.open', re, url: href }))
      if (reply.t !== 'ok') throw new Error('unexpected reply')
      setUrl('')
      setNotice({ error: false, text: 'Opened on the laptop.' })
    } catch (error) {
      setNotice({ error: true, text: errorText(error) })
    }
    setBusy(false)
  }

  return (
    <section className="group">
      <h2 className="group-title">Open on laptop</h2>
      <div className="list">
        <div className="list-pad field">
          <label htmlFor={inputId}>Link to open</label>
          <input
            id={inputId}
            type="url"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="https://"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
        </div>
        <button
          type="button"
          className="list-row action"
          disabled={busy || !url.trim()}
          onClick={open}
        >
          {busy ? 'Opening' : 'Open on laptop'}
        </button>
      </div>
      {notice && (
        <p className="group-note" role={notice.error ? 'alert' : 'status'}>
          {notice.text}
        </p>
      )}
    </section>
  )
}
