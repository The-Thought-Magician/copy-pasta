import {
  approveChallenge,
  approveSessionChallenge,
  FEATURE_APPROVE_SESSION,
  FEATURE_APPROVE_VERIFY,
} from '@copy-pasta/protocol'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Connection } from '../net/connection.ts'
import { PasskeyError } from '../net/passkey.ts'
import { BottomSheet } from './BottomSheet.tsx'
import type { Asks } from './useAsks.ts'

type Props = { conn: Connection; asks: Asks; now?: (() => number) | undefined }

const MINUTE = 60_000

export function ago(ms: number): string {
  const minutes = Math.floor(Math.max(ms, 0) / MINUTE)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  return `${Math.floor(minutes / 60)} h ago`
}

// Permission questions that Claude Code is waiting on, in a sheet from the bottom of the screen.
// Approve starts a fresh passkey check, only when tapped here.
// An older laptop that cannot check it takes the answer over the unlocked session, as before.
export function AskPrompt({ conn, asks, now = Date.now }: Props) {
  const snapshot = useSyncExternalStore(conn.subscribe, conn.getSnapshot)
  const sending = useRef(new Set<string>())
  const body = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState<string>()
  const [clock, setClock] = useState(now)
  const { shown, notice, setNotice } = asks
  const current = shown[0]
  const focusId = current?.id
  const focusChoice = asks.pinnedChoice
  const verified = snapshot.features?.includes(FEATURE_APPROVE_VERIFY) === true
  const canSession = snapshot.features?.includes(FEATURE_APPROVE_SESSION) === true

  useEffect(() => {
    if (!focusId) return
    setClock(now())
    const timer = setInterval(() => setClock(now()), MINUTE / 2)
    return () => clearInterval(timer)
  }, [focusId, now])

  useEffect(() => {
    if (!focusId) return
    if (focusChoice)
      body.current?.querySelector<HTMLElement>(`[data-choice="${focusChoice}"]`)?.focus()
  }, [focusId, focusChoice])

  // The laptop makes a challenge for this question, the passkey signs it, and the laptop checks the signature.
  async function checked(id: string, challenge: typeof approveChallenge) {
    const began = await conn.request((re) => ({ t: 'ask.begin', re, id }))
    if (began.t !== 'ask.challenge') throw new Error('no challenge')
    return conn.assert(await challenge(id, began.nonce))
  }

  async function answer(id: string, kind: 'allow' | 'deny' | 'session', done: string) {
    if (sending.current.has(id)) return
    sending.current.add(id)
    try {
      if (kind === 'session') {
        const assertion = await checked(id, approveSessionChallenge)
        await conn.request((re) => ({ t: 'ask.session', re, id, assertion }))
      } else if (kind === 'allow' && verified) {
        const assertion = await checked(id, approveChallenge)
        await conn.request((re) => ({ t: 'ask.approve', re, id, assertion }))
      } else {
        await conn.request((re) => ({ t: 'ask.answer', re, id, allow: kind === 'allow' }))
      }
      setNotice(done)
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

  // The result of an answer goes away by itself.
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(undefined), 4000)
    return () => clearTimeout(timer)
  }, [notice, setNotice])

  const status = notice && (
    <p role="status" className="ask-notice">
      {notice}{' '}
      <button type="button" className="btn" onClick={() => setNotice(undefined)}>
        Close
      </button>
    </p>
  )
  if (!current) return status ? <section className="ask">{status}</section> : null
  const [first = '', ...rest] = current.detail.split('\n')
  const more = rest.join('\n').trim()
  const open = expanded === current.id
  const where = current.label ? ` in ${current.label}` : ''
  return (
    <BottomSheet
      title={`Claude Code wants to use ${current.tool}${where}`}
      onClose={() => asks.later(current.id)}
    >
      <div ref={body} className="approve-body">
        <div className="approve-scroll">
          <p className="approve-meta">
            {[
              snapshot.host,
              current.label,
              shown.length > 1 ? `1 of ${shown.length}` : '',
              ago(clock - current.at),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {first && <p className="approve-first">{first}</p>}
          {more && (
            <>
              {open && <pre className="approve-more">{more}</pre>}
              <button
                type="button"
                className="approve-fold"
                aria-expanded={open}
                onClick={() => setExpanded(open ? undefined : current.id)}
              >
                {open ? 'Hide' : 'Show all'}
              </button>
            </>
          )}
          {verified && <p className="approve-hint">Approve asks for your passkey.</p>}
          {status}
        </div>
        <div className="approve-actions">
          <button
            type="button"
            className="btn primary block"
            data-choice="allow"
            onClick={() => void answer(current.id, 'allow', 'Approved.')}
          >
            Approve
          </button>
          {canSession && current.term && (
            <button
              type="button"
              className="btn block"
              onClick={() =>
                void answer(current.id, 'session', `Allowed ${current.tool}${where} until it ends.`)
              }
            >
              Allow {current.tool}
              {current.label ? ` in ${current.label}` : ' in this terminal'} until it ends
            </button>
          )}
        </div>
        <div className="approve-apart">
          <button
            type="button"
            className="btn danger"
            data-choice="deny"
            onClick={() => void answer(current.id, 'deny', 'Denied.')}
          >
            Deny
          </button>
          <button type="button" className="btn" onClick={() => asks.later(current.id)}>
            Later
          </button>
        </div>
      </div>
    </BottomSheet>
  )
}
