import { parseRule, ruleChallenge } from '@copy-pasta/protocol'
import { useId, useState } from 'react'
import type { Connection } from '../net/connection.ts'
import { PasskeyError } from '../net/passkey.ts'
import { BottomSheet } from './BottomSheet.tsx'
import { formatWhen } from './DevicesScreen.tsx'
import { errorText } from './errors.ts'
import { useApprovalLists } from './useApprovalLists.ts'
import type { Asks } from './useAsks.ts'

export type ApprovalsProps = {
  features: readonly string[]
  asks: Asks
  // Opens a terminal in the Terminal tab.
  onOpenTerminal(id: string): void
}

type Props = ApprovalsProps & { conn: Connection; onBack(): void }

const STATE_TEXT = { working: 'Working', waiting: 'Waiting for you', done: 'Done' } as const

export const waitingRow = (count: number) =>
  count === 0 ? 'Approvals' : `Approvals · ${count} waiting`

function firstLine(text: string): string {
  return text.split('\n')[0] as string
}

export function ApprovalsPage({ conn, features, asks, onBack, onOpenTerminal }: Props) {
  const lists = useApprovalLists(conn, features)
  const [notice, setNotice] = useState<string | undefined>()
  const [editing, setEditing] = useState<{ old: string | undefined } | undefined>()

  async function run(task: () => Promise<void>): Promise<boolean> {
    try {
      await task()
      setNotice(undefined)
      return true
    } catch (error) {
      setNotice(
        error instanceof PasskeyError
          ? error.kind === 'cancelled'
            ? 'The passkey check was cancelled. Nothing was changed.'
            : 'The passkey check did not work. Nothing was changed.'
          : errorText(error),
      )
      return false
    }
  }

  const revoke = (id: string) =>
    run(async () => void (await conn.request((re) => ({ t: 'rule.revoke', re, id }))))
  const remove = (rule: string) =>
    run(async () => void (await conn.request((re) => ({ t: 'rule.remove', re, rule }))))

  // Adding needs a fresh passkey check made for this text. A change is an add of the new text, then a removal of the old.
  function save(rule: string, old: string | undefined): Promise<boolean> {
    return run(async () => {
      const began = await conn.request((re) => ({ t: 'rule.begin', re, rule }))
      if (began.t !== 'rule.challenge') throw new Error('no challenge')
      const assertion = await conn.assert(await ruleChallenge(rule, began.nonce))
      await conn.request((re) => ({ t: 'rule.add', re, rule, assertion }))
      const added = parseRule(rule)
      if (old !== undefined && added.ok && added.text !== old) {
        await conn.request((re) => ({ t: 'rule.remove', re, rule: old }))
      }
    })
  }

  const rules = features.includes('approve.rules')
  const claude = features.includes('approve.sessions')
  const answers = features.includes('approve.history')

  return (
    <div className="approvals">
      <div className="approvals-head">
        <button type="button" className="btn text" onClick={onBack}>
          ‹ More
        </button>
        <h2 className="approvals-title">Approvals</h2>
      </div>
      {notice && (
        <p role="status" className="approvals-notice">
          {notice}
        </p>
      )}

      <section className="group" aria-label="Waiting">
        <h3 className="group-title">Waiting</h3>
        {asks.all.length === 0 ? (
          <p className="group-note">Nothing is waiting for you.</p>
        ) : (
          <ul className="list">
            {asks.all.map((ask) => (
              <li key={ask.id}>
                <button type="button" className="list-row" onClick={() => asks.open(ask.id)}>
                  <span className="list-label">
                    {ask.tool}
                    {ask.label ? ` in ${ask.label}` : ''}
                    <span className="list-detail">{firstLine(ask.detail)}</span>
                  </span>
                  <span className="list-chevron" aria-hidden="true">
                    ›
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {claude && (
        <section className="group" aria-label="Claude sessions">
          <h3 className="group-title">Claude sessions</h3>
          {lists.claude === undefined || lists.claude.length === 0 ? (
            <p className="group-note">No Claude Code session has reported from a terminal yet.</p>
          ) : (
            <ul className="list">
              {lists.claude.map((session) => (
                <li key={session.terminal}>
                  <button
                    type="button"
                    className="list-row"
                    onClick={() => onOpenTerminal(session.terminal)}
                  >
                    <span className="list-label">{session.label}</span>
                    <span className={`list-value approvals-state-${session.state}`}>
                      {STATE_TEXT[session.state]}
                    </span>
                    <span className="list-chevron" aria-hidden="true">
                      ›
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {rules && (
        <section className="group" aria-label="Session rules">
          <h3 className="group-title">Session rules</h3>
          {lists.sessionRules === undefined || lists.sessionRules.length === 0 ? (
            <p className="group-note">
              Choosing "Allow … until it ends" on a request adds a rule here. It ends with the
              terminal.
            </p>
          ) : (
            <ul className="list">
              {lists.sessionRules.map((rule) => (
                <li key={rule.id} className="list-row">
                  <span className="list-label">
                    {rule.tool} in {rule.label}
                  </span>
                  <button
                    type="button"
                    className="btn text danger"
                    onClick={() => void revoke(rule.id)}
                  >
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {rules && (
        <section className="group" aria-label="Default rules">
          <h3 className="group-title">Default rules</h3>
          <p className="group-note">
            A request that matches a rule is allowed at once, in a terminal opened here. Rules widen
            what runs without you. Adding or changing one asks for your passkey.
          </p>
          {lists.rules !== undefined && lists.rules.length > 0 && (
            <ul className="list">
              {lists.rules.map((rule) => (
                <li key={rule}>
                  <div className="list-row approvals-row">
                    <span className="list-label approvals-rule">{rule}</span>
                    <button
                      type="button"
                      className="btn text"
                      aria-label={`Edit ${rule}`}
                      onClick={() => setEditing({ old: rule })}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn text danger"
                      aria-label={`Delete ${rule}`}
                      onClick={() => void remove(rule)}
                    >
                      Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="btn" onClick={() => setEditing({ old: undefined })}>
            Add a rule
          </button>
        </section>
      )}

      {answers && (
        <section className="group" aria-label="History">
          <h3 className="group-title">History</h3>
          {lists.answers === undefined || lists.answers.length === 0 ? (
            <p className="group-note">No answers yet.</p>
          ) : (
            <ul className="list">
              {[...lists.answers].reverse().map((item) => (
                <li key={`${item.at}-${item.tool}-${item.by}`}>
                  <div className="list-row">
                    <span className="list-label">
                      {item.tool}
                      {item.label ? ` in ${item.label}` : ''}
                      <span className="list-detail">
                        {item.allow ? 'Allowed' : 'Denied'} by {item.by} · {formatWhen(item.at)}
                      </span>
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {editing && (
        <RuleSheet
          old={editing.old}
          onClose={() => setEditing(undefined)}
          onSave={async (text) => {
            if (await save(text, editing.old)) setEditing(undefined)
          }}
        />
      )}
    </div>
  )
}

function RuleSheet({
  old,
  onClose,
  onSave,
}: {
  old: string | undefined
  onClose(): void
  onSave(text: string): Promise<void>
}) {
  const [text, setText] = useState(old ?? '')
  const [busy, setBusy] = useState(false)
  const fieldId = useId()
  const parsed = parseRule(text)
  return (
    <BottomSheet title={old === undefined ? 'Add a rule' : 'Change a rule'} onClose={onClose}>
      <label htmlFor={fieldId} className="group-note">
        A tool, and after a colon the start of a command or a folder: Read, Bash: git status, Edit:
        ~/code/app
      </label>
      <input
        id={fieldId}
        className="approvals-input"
        value={text}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        onChange={(event) => setText(event.target.value)}
      />
      {text !== '' && !parsed.ok && (
        <p role="alert" className="approvals-notice">
          {parsed.error}
        </p>
      )}
      <button
        type="button"
        className="btn primary"
        disabled={!parsed.ok || busy}
        onClick={() => {
          setBusy(true)
          void onSave(text).finally(() => setBusy(false))
        }}
      >
        Save with passkey
      </button>
      <button type="button" className="btn" onClick={onClose}>
        Cancel
      </button>
    </BottomSheet>
  )
}
