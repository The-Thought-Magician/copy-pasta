import type { Snapshot } from '../net/connection.ts'
import { describeStatus, type LaptopInfo } from './laptopStatus.ts'
import { PathBadge } from './PathBadge.tsx'

const LABELS = {
  connecting: 'Connecting',
  offline: 'Laptop offline',
  locked: 'Locked',
  'identity-failed': 'Laptop not recognised',
  unpaired: 'Not paired',
} as const

type Props = { snapshot: Snapshot; laptop?: LaptopInfo | undefined; onLock(): void }

export function StatusBar({ snapshot, laptop, onLock }: Props) {
  const connected = snapshot.status === 'connected'
  const text =
    snapshot.status === 'connected'
      ? ['Connected', snapshot.host].filter(Boolean).join(' to ')
      : LABELS[snapshot.status]
  return (
    <header className="statusbar">
      <p role="status" className={`status ${snapshot.status}`}>
        {text}
      </p>
      {connected && <PathBadge />}
      {connected && (
        <button type="button" className="btn" onClick={onLock}>
          Lock
        </button>
      )}
      {connected && laptop && <p className="laptop-line">{describeStatus(laptop)}</p>}
    </header>
  )
}
