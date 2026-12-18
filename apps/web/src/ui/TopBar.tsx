import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { Snapshot } from '../net/connection.ts'
import { getPath, subscribePath } from '../net/path.ts'
import { type LaptopChoice, LaptopSwitcher } from './LaptopSwitcher.tsx'

const PATHS = {
  relay: ['Relay', 'Through the copy-pasta server, which only passes encrypted messages on.'],
  direct: ['Direct', 'Straight between this phone and the laptop.'],
  turn: ['TURN', 'Through a relay server that only passes encrypted data on.'],
} as const

const STATES = {
  connecting: ['Reconnecting…', 'Reaching the laptop. This app keeps trying by itself.'],
  offline: ['Offline', 'The laptop did not answer. Check that it is on and copy-pasta is running.'],
  locked: ['Locked', 'Unlock with your passkey to use the laptop.'],
  'identity-failed': [
    'Not recognised',
    'This laptop did not prove it is the one you paired. Forget it under More and pair again.',
  ],
  unpaired: [
    'Not paired',
    'The laptop no longer accepts this phone. Forget it under More and pair again.',
  ],
} as const

type Props = {
  snapshot: Snapshot
  laptops: LaptopChoice[]
  selectedId: string
  onSelect(id: string): void
  onLock(): void
}

// One line: the laptop, a word for the connection (never only a colour) that opens its details, and Lock.
export function TopBar({ snapshot, laptops, selectedId, onSelect, onLock }: Props) {
  const path = useSyncExternalStore(subscribePath, getPath)
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const popId = useId()
  const kind = snapshot.status === 'connected' ? path : snapshot.status
  const connected = snapshot.status === 'connected'
  const [word, detail] =
    snapshot.status === 'connected' ? ['Connected', PATHS[path][1]] : STATES[snapshot.status]
  const name = laptops.find((laptop) => laptop.id === selectedId)?.name

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    const onPointer = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPointer)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointer)
    }
  }, [open])

  return (
    <header className="topbar">
      <LaptopSwitcher laptops={laptops} selectedId={selectedId} onSelect={onSelect} />
      <div className="topbar-conn" ref={box}>
        <span role="status" className="visually-hidden">
          {word}
        </span>
        <button
          type="button"
          className={`topbar-state state-${kind}`}
          data-path={connected ? path : undefined}
          aria-expanded={open}
          aria-controls={popId}
          aria-haspopup="dialog"
          onClick={() => setOpen(!open)}
        >
          <span className="topbar-dot" aria-hidden="true" />
          {word}
        </button>
        {open && (
          <div id={popId} className="topbar-pop" role="dialog" aria-label="Connection details">
            <span className="topbar-pop-title">{word}</span>
            {connected && <span>Path: {PATHS[path][0]}</span>}
            <span>{detail}</span>
            {name && <span className="hint">Laptop: {name}</span>}
          </div>
        )}
      </div>
      {connected && (
        <button type="button" className="btn text topbar-lock" onClick={onLock}>
          Lock
        </button>
      )}
    </header>
  )
}
