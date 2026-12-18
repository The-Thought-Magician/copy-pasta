import type { ReactNode } from 'react'

type Props = { why: string; next?: string | undefined; children?: ReactNode }

// An empty or failed screen says why, then offers the next step, one idea per line.
export function EmptyState({ why, next, children }: Props) {
  return (
    <div className="empty-state">
      <p className="empty-why">{why}</p>
      {next && <p className="empty-next">{next}</p>}
      {children}
    </div>
  )
}
