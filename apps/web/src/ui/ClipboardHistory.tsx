import type { AgentMessage } from '@copy-pasta/protocol'
import { useEffect, useRef, useState } from 'react'
import type { Connection } from '../net/connection.ts'
import { EmptyState } from './EmptyState.tsx'
import { errorText } from './errors.ts'

type Props = {
  conn: Connection
  clipboard: { writeText(text: string): Promise<void> }
  visible: boolean
  onGet(): void
}

type List = Extract<AgentMessage, { t: 'clip.list' }>
type Notice = { error: boolean; text: string }

const OFF = 'Clipboard history is off in Windows. Turn it on in Settings, System, Clipboard.'
const KINDS = { image: 'Image', other: 'Not text' } as const

function time(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

export function ClipboardHistory({ conn, clipboard, visible, onGet }: Props) {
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
    <div className="history-box">
      {text !== undefined && (
        <div className="received">
          <pre className="history-text">{text}</pre>
          <div className="row">
            <button type="button" className="btn" onClick={() => copy(text)}>
              Copy
            </button>
            <button type="button" className="btn" onClick={() => setText(undefined)}>
              Back to list
            </button>
          </div>
        </div>
      )}
      {text === undefined && !list && (
        <button type="button" className="btn" disabled={busy} onClick={load}>
          {busy ? 'Loading history' : 'Show history'}
        </button>
      )}
      {text === undefined && list && (
        <>
          <div className="row">
            <button type="button" className="btn" disabled={busy} onClick={load}>
              {busy ? 'Loading history' : 'Refresh'}
            </button>
            <button type="button" className="btn" onClick={close}>
              Hide history
            </button>
          </div>
          {list.state === 'off' && <p>{OFF}</p>}
          {list.state === 'unsupported' && (
            <EmptyState
              why="This laptop has no clipboard history."
              next="Update copy-pasta on the laptop."
            />
          )}
          {list.state === 'available' && list.items.length === 0 && (
            <EmptyState why="No history yet." next="Text you copy on the laptop shows here.">
              <button type="button" className="btn" onClick={onGet}>
                Get from laptop
              </button>
            </EmptyState>
          )}
          <ul className="history">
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
        </>
      )}
      {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    </div>
  )
}
