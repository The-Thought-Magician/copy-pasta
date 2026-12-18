import { useEffect, useId, useState } from 'react'

export type LaptopChoice = { id: string; name: string }

type Props = { laptops: LaptopChoice[]; selectedId: string; onSelect(id: string): void }

export function LaptopSwitcher({ laptops, selectedId, onSelect }: Props) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const current = laptops.find((laptop) => laptop.id === selectedId)

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <div className="laptop-switch">
      <button
        type="button"
        className="btn laptop-switch-button"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={`Laptop: ${current?.name ?? ''}. Change laptop`}
        onClick={() => setOpen(!open)}
      >
        <span className="laptop-switch-name">{current?.name}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <ul id={listId} className="laptop-switch-list" aria-label="Laptops">
          {laptops.map((laptop) => (
            <li key={laptop.id}>
              <button
                type="button"
                className="btn laptop-switch-item"
                aria-current={laptop.id === selectedId}
                onClick={() => {
                  setOpen(false)
                  if (laptop.id !== selectedId) onSelect(laptop.id)
                }}
              >
                {laptop.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
