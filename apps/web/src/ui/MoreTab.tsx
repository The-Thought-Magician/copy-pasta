import { type ReactNode, useEffect, useState } from 'react'
import type { Connection } from '../net/connection.ts'
import { ApprovalsPage, type ApprovalsProps, waitingRow } from './ApprovalsPage.tsx'
import { LaptopsSection } from './LaptopsSection.tsx'
import { describeStatus, type LaptopInfo } from './laptopStatus.ts'
import { PowerTab } from './PowerTab.tsx'

type Props = {
  conn: Connection
  laptop?: LaptopInfo | undefined
  // Set only when the laptop lists devices or activity.
  onDevices?: (() => void) | undefined
  // Set when the laptop can ask for approvals: the first row, and the page it opens.
  approvals?: ApprovalsProps | undefined
  // The notification settings, when the laptop offers them.
  notify?: ReactNode
  connected: boolean
  // Tells the session which page is open, by name, and `undefined` when none is.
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
  onView,
  onAdd,
  onForget,
}: Props) {
  const [page, setPage] = useState(false)
  const open = page && approvals !== undefined && connected
  useEffect(() => {
    onView?.(open ? 'approvals' : undefined)
  }, [open, onView])
  if (open && approvals) {
    return (
      <div className="tab">
        <ApprovalsPage
          conn={conn}
          {...approvals}
          onBack={() => setPage(false)}
          onOpenTerminal={(id) => {
            setPage(false)
            approvals.onOpenTerminal(id)
          }}
        />
      </div>
    )
  }
  return (
    <div className="tab">
      {approvals && (
        <section className="group" aria-label="Approvals">
          <div className="list">
            <button type="button" className="list-row" onClick={() => setPage(true)}>
              <span className="list-label">{waitingRow(approvals.asks.all.length)}</span>
              <span className="list-chevron" aria-hidden="true">
                ›
              </span>
            </button>
          </div>
        </section>
      )}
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
