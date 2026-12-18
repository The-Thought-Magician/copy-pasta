import type { ReactNode } from 'react'
import type { Connection } from '../net/connection.ts'
import { LaptopsSection } from './LaptopsSection.tsx'
import { describeStatus, type LaptopInfo } from './laptopStatus.ts'
import { PowerTab } from './PowerTab.tsx'

type Props = {
  conn: Connection
  laptop?: LaptopInfo | undefined
  // Set only when the laptop lists devices or activity.
  onDevices?: (() => void) | undefined
  // The "Approvals · N waiting" row, put at the very top by the approvals feature.
  approvals?: ReactNode
  // The notification settings, when the laptop offers them.
  notify?: ReactNode
  connected: boolean
  // Tells the session which page is open, by name; unused until the tab has pages.
  onView?: ((name: string | undefined) => void) | undefined
  onAdd(): void
  onForget(): void
}

export function MoreTab({
  conn,
  laptop,
  onDevices,
  approvals,
  notify,
  connected,
  onAdd,
  onForget,
}: Props) {
  return (
    <div className="tab">
      {/* SLOT: Approvals · N waiting. The approvals feature fills it; nothing else goes above it. */}
      {approvals}
      {(laptop || onDevices) && (
        <section className="group" aria-label="This laptop">
          <h2 className="group-title">This laptop</h2>
          <div className="list">
            {laptop && (
              <p className="list-row more-line">
                <span className="list-label">{describeStatus(laptop)}</span>
              </p>
            )}
            {onDevices && (
              <button type="button" className="list-row" onClick={onDevices}>
                <span className="list-label">Devices and activity</span>
                <span className="list-chevron" aria-hidden="true">
                  ›
                </span>
              </button>
            )}
          </div>
        </section>
      )}
      {notify}
      <PowerTab conn={conn} />
      {connected && <LaptopsSection onAdd={onAdd} onForget={onForget} />}
    </div>
  )
}
