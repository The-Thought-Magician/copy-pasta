import {
  type AgentMessage,
  type Answer,
  type ClaudeSession,
  FEATURE_APPROVE_HISTORY,
  FEATURE_APPROVE_RULES,
  FEATURE_APPROVE_SESSIONS,
  type FileChunk,
  type SessionRule,
} from '@copy-pasta/protocol'
import { useEffect, useState } from 'react'
import type { Connection } from '../net/connection.ts'

export type ApprovalLists = {
  rules: string[] | undefined
  sessionRules: SessionRule[] | undefined
  claude: ClaudeSession[] | undefined
  answers: Answer[] | undefined
}

const NONE: ApprovalLists = {
  rules: undefined,
  sessionRules: undefined,
  claude: undefined,
  answers: undefined,
}

// What the Approvals page lists, read from the laptop while the page is shown. The laptop sends each list again when it changes.
// Only the lists that the laptop offers are asked for, so an older laptop is never sent a message it does not know.
export function useApprovalLists(conn: Connection, features: readonly string[]): ApprovalLists {
  const [lists, setLists] = useState<ApprovalLists>(NONE)
  const rules = features.includes(FEATURE_APPROVE_RULES)
  const claude = features.includes(FEATURE_APPROVE_SESSIONS)
  const answers = features.includes(FEATURE_APPROVE_HISTORY)

  useEffect(() => {
    const apply = (message: AgentMessage | FileChunk) => {
      if (message.t === 'rules.list') {
        setLists((now) => ({ ...now, rules: message.defaults, sessionRules: message.sessions }))
      } else if (message.t === 'claude.list') {
        setLists((now) => ({ ...now, claude: message.sessions }))
      } else if (message.t === 'answers.list') {
        setLists((now) => ({ ...now, answers: message.items }))
      }
    }
    const off = conn.onMessage(apply)
    let live = true
    const ask = (build: Parameters<Connection['request']>[0]) =>
      conn.request(build).then(
        (answer) => {
          if (live) apply(answer)
        },
        () => {
          // Asked for again when the page is opened next time.
        },
      )
    if (rules) void ask((re) => ({ t: 'rules.get', re }))
    if (claude) void ask((re) => ({ t: 'claude.get', re }))
    if (answers) void ask((re) => ({ t: 'answers.get', re }))
    return () => {
      live = false
      off()
      setLists(NONE)
    }
  }, [conn, rules, claude, answers])

  return lists
}
