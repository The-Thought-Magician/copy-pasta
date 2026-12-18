import { FEATURE_TERM_OWNER } from '@copy-pasta/protocol'
import { useEffect, useState } from 'react'
import type { Connection, Snapshot } from '../net/connection.ts'

// Who opened each terminal, by terminal id; a terminal opened before the laptop kept the record has null.
// Asked for only when the laptop lists "term.owner", and again whenever the laptop sends a new list of terminals.
export function useTermOwners(
  conn: Connection,
  snapshot: Pick<Snapshot, 'features' | 'status' | 'terms'>,
): Map<string, string | null> | undefined {
  const [owners, setOwners] = useState<Map<string, string | null> | undefined>()
  const active = snapshot.status === 'connected' && snapshot.features?.includes(FEATURE_TERM_OWNER)
  const { terms } = snapshot

  useEffect(() => {
    if (!active || terms.length === 0) {
      setOwners(undefined)
      return
    }
    let live = true
    conn
      .request((re) => ({ t: 'term.who', re }))
      .then(
        (reply) => {
          if (live && reply.t === 'term.owners') {
            setOwners(new Map(reply.owners.map((owner) => [owner.id, owner.by])))
          }
        },
        () => {
          // The terminals are listed without it. The next change asks again.
        },
      )
    return () => {
      live = false
    }
  }, [conn, active, terms])

  return owners
}
