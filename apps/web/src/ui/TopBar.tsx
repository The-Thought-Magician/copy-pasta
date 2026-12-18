import { useSyncExternalStore } from 'react'
import type { Snapshot } from '../net/connection.ts'
import { getPath, subscribePath } from '../net/path.ts'
import { type LaptopChoice, LaptopSwitcher } from './LaptopSwitcher.tsx'

const PATHS = { relay: 'Relay', direct: 'Direct', turn: 'TURN' } as const

const STATES = {
  connecting: 'Connecting',
  offline: 'Offline',
  locked: 'Locked',
  'identity-failed': 'Not recognised',
  unpaired: 'Not paired',
} as const

type Props = {
  snapshot: Snapshot
  laptops: LaptopChoice[]
  selectedId: string
  onSelect(id: string): void
  onLock(): void
}

// One line: the laptop, how the phone reaches it (a word, never only a colour), and Lock.
export function TopBar({ snapshot, laptops, selectedId, onSelect, onLock }: Props) {
  const path = useSyncExternalStore(subscribePath, getPath)
  const connected = snapshot.status === 'connected'
  const kind = connected ? path : snapshot.status
  return (
    <header className="topbar">
      <LaptopSwitcher laptops={laptops} selectedId={selectedId} onSelect={onSelect} />
      <span
        role="status"
        className={`topbar-state state-${kind}`}
        title={connected ? 'How this phone reaches the laptop' : undefined}
      >
        <span className="topbar-dot" aria-hidden="true" />
        {snapshot.status === 'connected' ? PATHS[path] : STATES[snapshot.status]}
      </span>
      {connected && (
        <button type="button" className="btn topbar-lock" onClick={onLock}>
          Lock
        </button>
      )}
    </header>
  )
}
