import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { Snapshot } from '../net/connection.ts'
import { getPath, subscribePath } from '../net/path.ts'
import { type LaptopChoice, LaptopSwitcher } from './LaptopSwitcher.tsx'
import { describeStatus, type LaptopInfo } from './laptopStatus.ts'

const PATHS = { relay: 'Relay', direct: 'Direct', turn: 'TURN' } as const

const WORDS = {
  connected: 'Connected',
  connecting: 'Reconnecting…',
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
  info?: LaptopInfo | undefined
}

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

// One line: the laptop, a word for the connection (tap it for the details), and Lock.
// The dot shape says it too: filled is connected, a ring is waiting, a dashed ring is a problem.
export function TopBar({ snapshot, laptops, selectedId, onSelect, onLock, info }: Props) {
  const path = useSyncExternalStore(subscribePath, getPath)
  const [open, setOpen] = useState(false)
  const [seen, setSeen] = useState<number | undefined>()
  const box = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const popId = useId()
  const connected = snapshot.status === 'connected'
  const name = laptops.find((laptop) => laptop.id === selectedId)?.name ?? snapshot.host

  // The moment the connection leaves "connected" is when the laptop was last seen.
  useEffect(() => {
    if (!connected) return undefined
    return () => setSeen(Date.now())
  }, [connected])

  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      button.current?.focus()
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <header className="topbar">
      <LaptopSwitcher laptops={laptops} selectedId={selectedId} onSelect={onSelect} />
      <div className="topbar-status" ref={box}>
        <button
          ref={button}
          type="button"
          className={`topbar-state state-${snapshot.status}`}
          data-path={connected ? PATHS[path] : undefined}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? popId : undefined}
          onClick={() => setOpen(!open)}
        >
          <span className="topbar-dot" aria-hidden="true" />
          <span role="status">{WORDS[snapshot.status]}</span>
        </button>
        {open && (
          <section id={popId} role="dialog" aria-label="Connection details" className="topbar-pop">
            <dl>
              <dt>Laptop</dt>
              <dd>{name}</dd>
              {connected && (
                <>
                  <dt>Path</dt>
                  <dd>{PATHS[path]}</dd>
                </>
              )}
              {snapshot.status === 'offline' && (
                <>
                  <dt>Last seen</dt>
                  <dd>{seen === undefined ? 'Not since this app opened' : clock(seen)}</dd>
                </>
              )}
              {connected && info && (
                <>
                  <dt>Status</dt>
                  <dd>{describeStatus(info)}</dd>
                </>
              )}
            </dl>
          </section>
        )}
      </div>
      {connected && (
        <button type="button" className="btn topbar-lock" onClick={onLock}>
          Lock
        </button>
      )}
    </header>
  )
}
