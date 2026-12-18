import type { ReactNode } from 'react'

const ICONS: Record<string, ReactNode> = {
  clipboard: (
    <>
      <rect x="6" y="5" width="12" height="16" rx="2" />
      <path d="M9 5V4h6v1M9 11h6M9 15h6" />
    </>
  ),
  files: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  terminal: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="m7 9 3 3-3 3M12 15h5" />
    </>
  ),
  screen: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M9 20h6M12 16v4" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1.5" />
      <circle cx="12" cy="12" r="1.5" />
      <circle cx="19" cy="12" r="1.5" />
    </>
  ),
}

type Props<Name extends string> = {
  tabs: readonly (readonly [Name, string])[]
  current: Name
  onSelect(name: Name): void
  // A red count on a tab, with the words a screen reader says after the tab name.
  badges?: Partial<Record<Name, { count: number; label: string }>> | undefined
}

export function TabBar<Name extends string>({ tabs, current, onSelect, badges }: Props<Name>) {
  return (
    <div role="tablist" aria-label="Sections" className="tabbar">
      {tabs.map(([name, label]) => {
        const badge = badges?.[name]
        return (
          <button
            key={name}
            type="button"
            role="tab"
            id={`tab-${name}`}
            aria-selected={current === name}
            aria-controls={`panel-${name}`}
            aria-label={badge ? `${label}, ${badge.label}` : undefined}
            className="tabbar-tab"
            onClick={() => onSelect(name)}
          >
            <svg
              className="tabbar-icon"
              viewBox="0 0 24 24"
              width="24"
              height="24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              {ICONS[name]}
            </svg>
            <span className="tabbar-label">{label}</span>
            {badge && (
              <span className="tabbar-badge" aria-hidden="true">
                {badge.count}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
