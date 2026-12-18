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
  // The notification settings, when the laptop offers them.
  notify?: ReactNode
  connected: boolean
  // Tells the session which page is open, by name; unused until the tab has pages.
  onView?: ((name: string | undefined) => void) | undefined
  onAdd(): void
  onForget(): void
}

export function MoreTab({ conn, laptop, onDevices, notify, connected, onAdd, onForget }: Props) {
  return (
    <div className="tab">
      {(laptop || onDevices) && (
        <section className="more-group" aria-label="This laptop">
          <h2>This laptop</h2>
          {laptop && <p className="more-line">{describeStatus(laptop)}</p>}
          {onDevices && (
            <button type="button" className="btn" onClick={onDevices}>
              Devices and activity
            </button>
          )}
        </section>
      )}
      {notify}
      <PowerTab conn={conn} />
      {connected && <LaptopsSection onAdd={onAdd} onForget={onForget} />}
    </div>
  )
}
