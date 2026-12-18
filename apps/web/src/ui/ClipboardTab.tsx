import { type AgentMessage, MAX_TEXT, utf8 } from '@copy-pasta/protocol'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { Connection } from '../net/connection.ts'
import { ClipboardHistory } from './ClipboardHistory.tsx'
import { errorText } from './errors.ts'
import { OpenLink } from './OpenLink.tsx'

type Props = {
  conn: Connection
  clipboard: { writeText(text: string): Promise<void> }
  schedule(task: () => void, ms: number): () => void
  visible: boolean
  // Set only when the laptop listed "link" in its features.
  canOpenLinks?: boolean
}

type Notice = { error: boolean; text: string }
type Received = { text: string; secret: boolean; pushed: boolean }

const PASSWORD_MS = 60_000
const MASK = '••••••••'

async function ask<T extends AgentMessage['t']>(
  conn: Connection,
  build: Parameters<Connection['request']>[0],
  expected: T,
): Promise<Extract<AgentMessage, { t: T }>> {
  const reply = await conn.request(build)
  if (reply.t !== expected) throw new Error('unexpected reply')
  return reply as Extract<AgentMessage, { t: T }>
}

export function ClipboardTab({ conn, clipboard, schedule, visible, canOpenLinks }: Props) {
  const [text, setText] = useState('')
  const [password, setPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | undefined>()
  const [received, setReceived] = useState<Received | undefined>()
  const [shown, setShown] = useState(false)
  const inputId = useId()
  const cancelTimer = useRef<(() => void) | undefined>(undefined)

  const show = useCallback(
    (next: Received) => {
      cancelTimer.current?.()
      cancelTimer.current = undefined
      setShown(false)
      setReceived(next)
      if (next.secret) {
        cancelTimer.current = schedule(() => {
          setReceived(undefined)
          setNotice({ error: false, text: 'The password was cleared from this screen.' })
        }, PASSWORD_MS)
      }
    },
    [schedule],
  )

  useEffect(
    () =>
      conn.onMessage((message) => {
        if (message.t === 'clip.value' && message.re === undefined) {
          show({ text: message.text, secret: message.secret, pushed: true })
        }
      }),
    [conn, show],
  )
  useEffect(() => () => cancelTimer.current?.(), [])

  async function send() {
    if (utf8(text).length > MAX_TEXT) {
      setNotice({ error: true, text: 'Too long. The limit is 64 KB.' })
      return
    }
    setBusy(true)
    try {
      await ask(conn, (re) => ({ t: 'clip.set', re, text, secret: password }), 'ok')
      if (password) setText('')
      setNotice({ error: false, text: 'Sent to the laptop.' })
    } catch (error) {
      setNotice({ error: true, text: errorText(error) })
    }
    setBusy(false)
  }

  async function get() {
    try {
      const value = await ask(conn, (re) => ({ t: 'clip.get', re }), 'clip.value')
      setNotice(undefined)
      show({ text: value.text, secret: value.secret, pushed: false })
    } catch (error) {
      setNotice({ error: true, text: errorText(error) })
    }
  }

  async function copy(value: string) {
    try {
      await clipboard.writeText(value)
      setNotice({ error: false, text: 'Copied.' })
    } catch {
      setNotice({ error: true, text: 'Could not copy. Select the text and copy it by hand.' })
    }
  }

  return (
    <section className="tab">
      <section className="group">
        <h2 className="group-title">Send to laptop</h2>
        <div className="list">
          <div className="list-pad field">
            <label htmlFor={inputId}>Text to send</label>
            {password ? (
              <input
                id={inputId}
                type="password"
                autoComplete="off"
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            ) : (
              <textarea
                id={inputId}
                rows={4}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            )}
          </div>
          <label className="switch list-row">
            <input
              type="checkbox"
              role="switch"
              aria-checked={password}
              checked={password}
              onChange={(event) => setPassword(event.target.checked)}
            />
            Password
          </label>
        </div>
        <button type="button" className="btn primary block" disabled={busy || !text} onClick={send}>
          {busy ? 'Sending' : 'Send to laptop'}
        </button>
      </section>

      {canOpenLinks && <OpenLink conn={conn} />}

      <section className="group">
        <h2 className="group-title">From laptop</h2>
        <div className="list">
          <button type="button" className="list-row action" onClick={get}>
            Get from laptop
          </button>
          {received && (
            <div className="list-pad received">
              {received.pushed && <p className="hint">Sent by the laptop</p>}
              <pre>{received.secret && !shown ? MASK : received.text}</pre>
              <div className="row">
                {received.secret && (
                  <button type="button" className="btn text" onClick={() => setShown(!shown)}>
                    {shown ? 'Hide' : 'Show'}
                  </button>
                )}
                <button type="button" className="btn text" onClick={() => copy(received.text)}>
                  Copy
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
      <ClipboardHistory conn={conn} clipboard={clipboard} visible={visible} onGet={get} />
      {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    </section>
  )
}
