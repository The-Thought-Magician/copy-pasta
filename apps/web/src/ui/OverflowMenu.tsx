import { useEffect, useId, useState } from 'react'

export type MenuItem = { label: string; onSelect(): void; disabled?: boolean }

type Props = { label: string; items: MenuItem[] }

// A button with three dots that opens a short list of actions. A tap outside, Escape or a choice closes it.
export function OverflowMenu({ label, items }: Props) {
  const [open, setOpen] = useState(false)
  const id = useId()

  useEffect(() => {
    if (!open) return
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [open])

  return (
    <div className="menu">
      <button
        type="button"
        className="btn menu-button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((now) => !now)}
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {open && (
        <>
          <button
            type="button"
            className="menu-backdrop"
            aria-label="Close the menu"
            tabIndex={-1}
            onClick={() => setOpen(false)}
          />
          <div id={id} role="menu" aria-label={label} className="menu-list">
            {items.map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                className="menu-item"
                disabled={item.disabled === true}
                onClick={() => {
                  setOpen(false)
                  item.onSelect()
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
