import { MonitorPicker } from './MonitorPicker.tsx'
import type { Choice, MonitorInfo } from './monitors.ts'
import { type MenuItem, OverflowMenu } from './OverflowMenu.tsx'

type Props = {
  canLive: boolean
  live: boolean
  onLive(): void
  monitors: readonly MonitorInfo[]
  choice: Choice
  onPick(choice: Choice): void
  canKeyboard: boolean
  keyboard: boolean
  onKeyboard(): void
  items: MenuItem[]
}

// One slim row over the picture: Live, which monitor, the keyboard, and the menu of everything else.
export function ScreenBar({
  canLive,
  live,
  onLive,
  monitors,
  choice,
  onPick,
  canKeyboard,
  keyboard,
  onKeyboard,
  items,
}: Props) {
  return (
    <div className="desk-bar">
      {canLive && (
        <button type="button" className="btn" aria-pressed={live} onClick={onLive}>
          Live
        </button>
      )}
      {monitors.length > 1 && <MonitorPicker monitors={monitors} choice={choice} onPick={onPick} />}
      <span className="desk-bar-fill" />
      {canKeyboard && (
        <button
          type="button"
          className="btn"
          aria-pressed={keyboard}
          aria-label="Keyboard"
          onClick={onKeyboard}
          // A tap here must not take the focus from the field, or the keyboard would close and open again.
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
        >
          <span aria-hidden="true">⌨</span>
        </button>
      )}
      <OverflowMenu label="More screen actions" items={items} />
    </div>
  )
}
