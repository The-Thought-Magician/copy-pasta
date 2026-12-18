import { type Ask, approveChallenge, FEATURE_APPROVE_VERIFY } from '@copy-pasta/protocol'
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { IntentStore } from '../intent.ts'
import type { Connection } from '../net/connection.ts'
import { PasskeyError } from '../net/passkey.ts'

type Props = { conn: Connection; intent: IntentStore }

// Permission questions that Claude Code is waiting on, read from the laptop after unlock, in a modal dialog.
// A tap on a notification only opens the dialog on that request; Approve starts a fresh passkey check, only when tapped here.
// An older laptop that cannot check it takes the answer over the unlocked session, as before.
export function AskPrompt({ conn, intent }: Props) {
  const store = intent
  const wanted = useSyncExternalStore(store.subscribe, store.get)
  const snapshot = useSyncExternalStore(conn.subscribe, conn.getSnapshot)
  const [asks, setAsks] = useState<Ask[]>([])
  const [loaded, setLoaded] = useState(false)
  const [notice, setNotice] = useState<string | undefined>()
  const sending = useRef(new Set<string>())
  const dialog = useRef<HTMLDivElement>(null)
  const titleId = useId()
  // Questions the owner put off; they stay on the laptop until they time out.
  const [later, setLater] = useState<string[]>([])
  const [pinned, setPinned] = useState<{ id: string; choice: 'allow' | 'deny' | undefined }>()
  const connected = snapshot.status === 'connected'
  const verified = snapshot.features?.includes(FEATURE_APPROVE_VERIFY) === true

  useEffect(() => {
    if (!connected) {
      setAsks([])
      setLoaded(false)
      return
    }
    const off = conn.onMessage((message) => {
      if (message.t === 'ask.new') {
        setAsks((now) => [...now.filter((ask) => ask.id !== message.ask.id), message.ask])
      } else if (message.t === 'ask.gone') {
        setAsks((now) => now.filter((ask) => ask.id !== message.id))
      }
    })
    let live = true
    conn
      .request((re) => ({ t: 'ask.get', re }))
      .then(
        (answer) => {
          if (!live || answer.t !== 'ask.list') return
          setAsks((now) => [
            ...answer.asks,
            ...now.filter((ask) => !answer.asks.some((known) => known.id === ask.id)),
          ])
          setLoaded(true)
        },
        () => {
          // The list is asked for again at the next connection.
        },
      )
    return () => {
      live = false
      off()
    }
  }, [conn, connected])

  // The laptop makes a challenge for this question, the passkey signs it, and the laptop checks the signature.
  async function approve(id: string): Promise<void> {
    const began = await conn.request((re) => ({ t: 'ask.begin', re, id }))
    if (began.t !== 'ask.challenge') throw new Error('no challenge')
    const assertion = await conn.assert(await approveChallenge(id, began.nonce))
    await conn.request((re) => ({ t: 'ask.approve', re, id, assertion }))
  }

  async function answer(id: string, allow: boolean): Promise<void> {
    if (sending.current.has(id)) return
    sending.current.add(id)
    try {
      if (allow && verified) await approve(id)
      else await conn.request((re) => ({ t: 'ask.answer', re, id, allow }))
      setNotice(allow ? 'Approved.' : 'Denied.')
    } catch (error) {
      setNotice(
        error instanceof PasskeyError
          ? error.kind === 'cancelled'
            ? 'The passkey check was cancelled. Nothing was approved.'
            : 'The passkey check did not work. Nothing was approved.'
          : 'That request is no longer waiting.',
      )
    } finally {
      sending.current.delete(id)
    }
  }

  // A tap on the notification, or on Approve or Deny in it, only opens the dialog on that request.
  // The owner reads it and taps; nothing is sent, and no passkey prompt starts, before that.
  const latest = useRef({ asks, store })
  latest.current = { asks, store }
  useEffect(() => {
    if (!wanted?.ask || !loaded) return
    const { ask: id, answer: choice } = wanted
    const now = latest.current
    now.store.done('ask')
    if (!now.asks.some((ask) => ask.id === id)) {
      setNotice('That request is no longer waiting.')
      return
    }
    setLater((ids) => ids.filter((known) => known !== id))
    setPinned({ id, choice })
  }, [wanted, loaded])

  const shown = asks
    .filter((ask) => !later.includes(ask.id))
    .sort((one, two) => Number(two.id === pinned?.id) - Number(one.id === pinned?.id))
  const current = shown[0]
  const focusId = current?.id
  const focusChoice = current && pinned?.id === current.id ? pinned.choice : undefined
  useEffect(() => {
    if (!focusId) return
    const button = focusChoice && dialog.current?.querySelector(`[data-choice="${focusChoice}"]`)
    ;((button as HTMLElement | null) ?? dialog.current)?.focus()
  }, [focusId, focusChoice])

  const status = notice && (
    <p role="status" className="ask-notice">
      {notice}{' '}
      <button type="button" className="btn" onClick={() => setNotice(undefined)}>
        Close
      </button>
    </p>
  )
  if (!current) return status ? <section className="ask">{status}</section> : null
  return (
    <div className="overlay">
      <div className="backdrop" aria-hidden="true" />
      <div
        ref={dialog}
        className="dialog ask-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        {shown.length > 1 && <p className="ask-count">1 of {shown.length}</p>}
        <h2 id={titleId} className="ask-title">
          Claude Code wants to use {current.tool}
          {current.label ? ` in ${current.label}` : ''}
        </h2>
        {current.detail && <pre className="ask-detail">{current.detail}</pre>}
        {verified && <p className="ask-hint">Approve asks for your passkey.</p>}
        {status}
        <div className="ask-actions">
          <button type="button" className="btn" onClick={() => setLater([...later, current.id])}>
            Later
          </button>
          <button
            type="button"
            className="btn"
            data-choice="deny"
            onClick={() => void answer(current.id, false)}
          >
            Deny
          </button>
          <button
            type="button"
            className="btn primary"
            data-choice="allow"
            onClick={() => void answer(current.id, true)}
          >
            Approve
          </button>
        </div>
      </div>
    </div>
  )
}
