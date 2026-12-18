import type { Choice, MonitorInfo } from './monitors.ts'

type Props = {
  monitors: readonly MonitorInfo[]
  choice: Choice
  onPick(choice: Choice): void
}

// "1  2  All": which monitor the Screen tab shows. Only for a laptop with more than one.
export function MonitorPicker({ monitors, choice, onPick }: Props) {
  return (
    <fieldset className="desk-set segmented">
      <legend className="visually-hidden">Monitor</legend>
      {monitors.map(({ id, primary }) => (
        <button
          key={id}
          type="button"
          className="btn"
          aria-pressed={choice === id}
          aria-label={primary ? `Monitor ${id}, the main one` : `Monitor ${id}`}
          onClick={() => onPick(id)}
        >
          {id}
        </button>
      ))}
      <button
        type="button"
        className="btn"
        aria-pressed={choice === null}
        onClick={() => onPick(null)}
      >
        All
      </button>
    </fieldset>
  )
}
