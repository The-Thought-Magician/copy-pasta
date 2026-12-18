import type { AgentMessage } from '@copy-pasta/protocol'
import { useEffect, useRef, useState } from 'react'
import type { Connection } from '../net/connection.ts'
import { EmptyState } from './EmptyState.tsx'
import { errorText } from './errors.ts'

type Props = {
  conn: Connection
  clipboard: { writeText(text: string): Promise<void> }
  visible: boolean
}

type List = Extract<AgentMessage, { t: 'clip.list' }>
type Notice = { error: boolean; text: string }

const OFF = 'Clipboard history is off in Windows. Turn it on in Settings, System, Clipboard.'
const KINDS = { image: 'Image', other: 'Not text' } as const

function time(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

export function ClipboardHistory({ conn, clipboard, visible }: Props) {
  const [list, setList] = useState<List | undefined>()
  const [text, setText] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | undefined>()
  const round = useRef(0)

  useEffect(() => {
    if (visible) return
    round.current += 1
    setList(undefined)
    setText(undefined)
    setBusy(false)
    setNotice(undefined)
  }, [visible])

  async function ask<T extends AgentMessage['t']>(
    build: Parameters<Connection['request']>[0],
    expected: T,
  ): Promise<Extract<AgentMessage, { t: T }> | undefined> {
    const mine = round.current
    setBusy(true)
    try {
      const reply = await conn.request(build)
      if (mine !== round.current) return undefined
      if (reply.t !== expected) throw new Error('unexpected reply')
      setNotice(undefined)
      return reply as Extract<AgentMessage, { t: T }>
    } catch (error) {
      if (mine === round.current) setNotice({ error: true, text: errorText(error) })
      return undefined
    } finally {
      if (mine === round.current) setBusy(false)
    }
  }

  async function load() {
    const reply = await ask((re) => ({ t: 'clip.history', re }), 'clip.list')
    if (reply) setList(reply)
  }

  async function open(id: string) {
    const reply = await ask((re) => ({ t: 'clip.item', re, id }), 'clip.text')
    if (reply) setText(reply.text)
  }

  async function copy(value: string) {
    try {
      await clipboard.writeText(value)
      setNotice({ error: false, text: 'Copied.' })
    } catch {
      setNotice({ error: true, text: 'Could not copy. Select the text and copy it by hand.' })
    }
  }

  function close() {
    round.current += 1
    setList(undefined)
    setText(undefined)
    setBusy(false)
    setNotice(undefined)
  }

  return (
    <section className="group history-box">
      <h2 className="group-title">History</h2>
      {text !== undefined && (
        <div className="list">
          <div className="list-pad received">
            <pre className="history-text">{text}</pre>
            <div className="row">
              <button type="button" className="btn text" onClick={() => copy(text)}>
                Copy
              </button>
              <button type="button" className="btn text" onClick={() => setText(undefined)}>
                Back to list
              </button>
            </div>
          </div>
        </div>
      )}
      {text === undefined && !list && (
        <div className="list">
          <button type="button" className="list-row action" disabled={busy} onClick={load}>
            {busy ? 'Loading history' : 'Show history'}
          </button>
        </div>
      )}
      {text === undefined && list && (
        <>
          <div className="list">
            <div className="list-pad row">
              <button type="button" className="btn text" disabled={busy} onClick={load}>
                {busy ? 'Loading history' : 'Refresh'}
              </button>
              <button type="button" className="btn text" onClick={close}>
                Hide history
              </button>
            </div>
          </div>
          {list.state === 'off' && (
            <EmptyState
              title="History is off"
              text={OFF}
              next="Turn it on in Windows, then tap Refresh."
            />
          )}
          {list.state === 'unsupported' && (
            <EmptyState
              title="No history on this laptop"
              text="This laptop has no clipboard history to show."
              next="Use Get from laptop to read what it copied last."
            />
          )}
          {list.state === 'available' && list.items.length === 0 && (
            <EmptyState
              title="The history is empty."
              text="Nothing was copied on the laptop since the history was turned on."
              next="Copy something there, then tap Refresh."
            />
          )}
          {list.items.length > 0 && (
            <ul className="list history">
              {list.items.map((item) => (
                <li key={item.id}>
                  {item.kind === 'text' ? (
                    <button
                      type="button"
                      className="history-item"
                      disabled={busy}
                      onClick={() => open(item.id)}
                    >
                      <span className="hint">{time(item.at)}</span>
                      <span className="history-preview">
                        {item.preview}
                        {item.cut ? '…' : ''}
                      </span>
                    </button>
                  ) : (
                    <div className="history-item">
                      <span className="hint">{time(item.at)}</span>
                      <span>{KINDS[item.kind]}</span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {notice && (
        <p className="group-note" role={notice.error ? 'alert' : 'status'}>
          {notice.text}
        </p>
      )}
    </section>
  )
}
