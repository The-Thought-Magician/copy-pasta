import { useSyncExternalStore } from 'react'
import { getPath, subscribePath } from '../net/path.ts'

const LABELS = { relay: 'Relay', direct: 'Direct', turn: 'TURN' } as const

// Which way the phone talks to the laptop right now.
export function PathBadge() {
  const path = useSyncExternalStore(subscribePath, getPath)
  return (
    <span className={`path-badge path-${path}`} title="How this phone reaches the laptop">
      {LABELS[path]}
    </span>
  )
}
