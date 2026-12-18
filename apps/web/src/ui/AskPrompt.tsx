import { type Ask, approveChallenge, FEATURE_APPROVE_VERIFY } from '@copy-pasta/protocol'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { IntentStore } from '../intent.ts'
import type { Connection } from '../net/connection.ts'
import { PasskeyError } from '../net/passkey.ts'

type Props = { conn: Connection; intent: IntentStore }

// Permission questions that Claude Code is waiting on, read from the laptop after unlock.
// A tap on Approve in a notification only opens this and starts the passkey check; Approve always needs a fresh one.
// An older laptop that cannot check it takes the answer over the unlocked session, as before.
export function AskPrompt({ conn, intent }: Props) {
  const store = intent
  const wanted = useSyncExternalStore(store.subscribe, store.get)
  const snapshot = useSyncExternalStore(conn.subscribe, conn.getSnapshot)
  const [asks, setAsks] = useState<Ask[]>([])
  const [loaded, setLoaded] = useState(false)
  const [notice, setNotice] = useState<string | undefined>()
  const sending = useRef(new Set<string>())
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

  // A tap on Approve or Deny in the notification: the passkey unlock has happened, so send what was chosen.
  const latest = useRef({ asks, answer, store })
  latest.current = { asks, answer, store }
  useEffect(() => {
    if (!wanted?.ask || !loaded) return
    const { ask: id, answer: choice } = wanted
    const now = latest.current
    now.store.done('ask')
    if (!now.asks.some((ask) => ask.id === id)) {
      setNotice('That request is no longer waiting.')
    } else if (choice) {
      void now.answer(id, choice === 'allow')
    }
  }, [wanted, loaded])

  if (asks.length === 0 && !notice) return null
  return (
    <section className="ask" aria-label="Permission requests">
      {asks.map((ask) => (
        <div key={ask.id} className="ask-card">
          <h2 className="ask-title">
            Claude Code wants to use {ask.tool}
            {ask.label ? ` in ${ask.label}` : ''}
          </h2>
          {ask.detail && <pre className="ask-detail">{ask.detail}</pre>}
          {verified && <p className="ask-hint">Approve asks for your passkey.</p>}
          <div className="row">
            <button type="button" className="btn" onClick={() => void answer(ask.id, false)}>
              Deny
            </button>
            <button type="button" className="btn primary" onClick={() => void answer(ask.id, true)}>
              Approve
            </button>
          </div>
        </div>
      ))}
      {notice && (
        <p role="status" className="ask-notice">
          {notice}{' '}
          <button type="button" className="btn" onClick={() => setNotice(undefined)}>
            Close
          </button>
        </p>
      )}
    </section>
  )
}
