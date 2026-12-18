import type { Ask } from '@copy-pasta/protocol'

type Props = {
  asks: Ask[]
  // The name of the page open in the current tab, if it has pages.
  view?: string | undefined
  onReview(): void
}

export const waitingText = (count: number) =>
  `${count} ${count === 1 ? 'request' : 'requests'} waiting`

// A slim bar under the top bar while questions wait; it takes room from the tab area, so nothing is hidden.
export function WaitingBanner({ asks, view, onReview }: Props) {
  const [first] = asks
  if (!first || view === 'approvals') return null
  const text =
    asks.length === 1
      ? `Claude needs you${first.label ? ` in ${first.label}` : ''}`
      : waitingText(asks.length)
  return (
    <div className="waiting-banner">
      <p className="waiting-text">{text}</p>
      <button type="button" className="waiting-review" onClick={onReview}>
        Review
      </button>
    </div>
  )
}
