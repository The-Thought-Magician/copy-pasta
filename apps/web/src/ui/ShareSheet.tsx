import { MAX_TEXT, parseLink, utf8 } from '@copy-pasta/protocol'
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { type Connection, RequestError } from '../net/connection.ts'
import type { Transfers } from '../net/transfers.ts'
import { SHARE_TTL_MS, type Shared } from '../share.ts'
import { errorText } from './errors.ts'

type Props = {
  item: Shared
  laptopName: string
  conn: Connection
  transfers: Transfers
  schedule(task: () => void, ms: number): () => void
  now(): number
  // The item is no longer needed in storage: it was sent.
  onSent(): void
  // The sheet goes away: Cancel, Done or the time limit.
  onClose(): void
}

type Action = 'copy' | 'open' | 'files'
type Notice = { error: boolean; text: string }

const PREVIEW = 300
const KB = 1024
const MB = KB * 1024

// The shared link, or the first word of the shared text that is one; apps often put the link in the text.
export function linkIn(item: Pick<Shared, 'url' | 'text'>): string | undefined {
  const direct = parseLink(item.url.trim())
  if (direct) return direct
  for (const word of item.text.split(/\s+/)) {
    const link = parseLink(word)
    if (link) return link
  }
  return undefined
}

export function sharedText(item: Pick<Shared, 'title' | 'url' | 'text'>): string {
  const parts = [item.text, item.url].filter((part, i, all) => part && all.indexOf(part) === i)
  const joined = parts.filter(
    (part) => !parts.some((other) => other !== part && other.includes(part)),
  )
  return joined.join('\n') || item.title
}

function size(bytes: number): string {
  if (bytes >= MB) return `${(bytes / MB).toFixed(1)} MB`
  return bytes >= KB ? `${(bytes / KB).toFixed(1)} KB` : `${bytes} B`
}

export function ShareSheet({
  item,
  laptopName,
  conn,
  transfers,
  schedule,
  now,
  onSent,
  onClose,
}: Props) {
  const snapshot = useSyncExternalStore(conn.subscribe, conn.getSnapshot)
  const [armed, setArmed] = useState<Action | undefined>()
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [notice, setNotice] = useState<Notice | undefined>()
  const asked = useRef(false)
  const close = useRef(onClose)
  close.current = onClose
  const titleId = useId()
  const text = sharedText(item)
  const link = linkIn(item)
  const canOpen = link !== undefined && snapshot.features?.includes('link') === true
  const reachable = ['connected', 'locked', 'connecting'].includes(snapshot.status)
  const { status, unlocking } = snapshot

  useEffect(() => {
    if (sent) return
    return schedule(() => close.current(), Math.max(0, item.at + SHARE_TTL_MS - now()))
  }, [item.at, schedule, now, sent])

  // One tap on a button is the user's say; a locked laptop is unlocked first and the send follows.
  useEffect(() => {
    if (!armed || status !== 'locked' || unlocking) return
    if (!asked.current) {
      asked.current = true
      void conn.unlock()
      return
    }
    asked.current = false
    setArmed(undefined)
    setNotice({ error: true, text: 'The laptop was not unlocked, so nothing was sent.' })
  }, [armed, status, unlocking, conn])

  useEffect(() => {
    if (!armed || status !== 'connected') return
    asked.current = false
    setArmed(undefined)
    void run(armed)
  })

  async function run(action: Action) {
    setBusy(true)
    try {
      if (action === 'files') {
        let started = 0
        for (const file of item.files) {
          try {
            await transfers.sendFile(file)
            started += 1
          } catch {
            // Reported below with the count.
          }
        }
        if (started === 0)
          throw new RequestError(
            'files',
            'None of the files could be sent. Each must be 100 MB or less.',
          )
        onSent()
        setSent(true)
        setNotice({
          error: false,
          text: `Sending ${started} of ${item.files.length} to the laptop's Downloads folder. Progress is in Files.`,
        })
      } else if (action === 'copy') {
        if (utf8(text).length > MAX_TEXT)
          throw new RequestError('long', 'Too long. The limit is 64 KB.')
        const reply = await conn.request((re) => ({ t: 'clip.set', re, text, secret: false }))
        if (reply.t !== 'ok') throw new Error('unexpected reply')
        onSent()
        setSent(true)
        setNotice({ error: false, text: 'Copied to the laptop clipboard.' })
      } else {
        const reply = await conn.request((re) => ({ t: 'link.open', re, url: link as string }))
        if (reply.t !== 'ok') throw new Error('unexpected reply')
        onSent()
        setSent(true)
        setNotice({ error: false, text: 'Opened on the laptop.' })
      }
    } catch (error) {
      setNotice({ error: true, text: errorText(error) })
    }
    setBusy(false)
  }

  function choose(action: Action) {
    setNotice(undefined)
    setArmed(action)
  }

  const idle = !armed && !busy && !sent
  const options: [Action, string, boolean][] = [
    ['copy', 'Copy to laptop clipboard', text !== ''],
    ['open', 'Open on laptop', canOpen],
    [
      'files',
      item.files.length === 1 ? 'Send the file' : `Send ${item.files.length} files`,
      item.files.length > 0,
    ],
  ]

  return (
    <div className="overlay">
      <button
        type="button"
        className="backdrop"
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
      />
      <div className="dialog share-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>Send to laptop</h2>
        <p className="share-target">To {laptopName}</p>
        <p className="share-source">Shared from another app</p>
        {item.replaced && <p role="status">This replaced an earlier share that was not sent.</p>}
        {item.left !== undefined && (
          <p role="status">
            {item.left === 1 ? '1 file was' : `${item.left} files were`} left out: at most 10 files
            and 100 MB together.
          </p>
        )}
        {text !== '' && (
          <p className="share-preview">
            {text.length > PREVIEW ? `${text.slice(0, PREVIEW)}...` : text}
          </p>
        )}
        {item.files.length > 0 && (
          <ul className="share-files">
            {item.files.map((file) => (
              <li key={`${file.name}:${file.size}:${file.lastModified}`}>
                {file.name} ({size(file.size)})
              </li>
            ))}
          </ul>
        )}
        {!reachable && (
          <p role="alert">The laptop cannot be reached now. Close this and try again later.</p>
        )}
        {armed && (
          <p role="status">
            {status === 'locked'
              ? 'Unlock with your passkey. It sends right after.'
              : 'Waiting for the laptop.'}
          </p>
        )}
        {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
        <div className="share-actions">
          {!sent &&
            options
              .filter(([, , shown]) => shown)
              .map(([action, label]) => (
                <button
                  key={action}
                  type="button"
                  className="btn primary"
                  disabled={!idle || !reachable}
                  onClick={() => choose(action)}
                >
                  {label}
                </button>
              ))}
          <button type="button" className="btn" onClick={onClose}>
            {sent ? 'Done' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>
  )
}
