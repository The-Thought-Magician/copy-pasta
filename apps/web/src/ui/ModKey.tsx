import type { Hold } from './modifiers.ts'

type Props = {
  name: string
  hold: Hold
  className?: string
  onTap(): void
}

// A modifier key: outlined while it waits for the next key, filled with a lock while it stays on.
export function ModKey({ name, hold, className = 'btn key', onTap }: Props) {
  return (
    <button
      type="button"
      className={`${className} mod-${hold}`}
      aria-pressed={hold !== 'off'}
      aria-label={hold === 'locked' ? `${name}, locked` : name}
      onClick={onTap}
    >
      {name}
      {hold === 'locked' && <span aria-hidden="true"> 🔒</span>}
    </button>
  )
}
