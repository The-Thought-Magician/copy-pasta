import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Connection } from '../net/connection.ts'
import type { Transfers } from '../net/transfers.ts'
import type { CreateTerminal } from '../terminal/xterm.ts'
import type { Viewport } from '../viewport.ts'
import { ClipboardTab } from './ClipboardTab.tsx'
import { DevicesScreen } from './DevicesScreen.tsx'
import { FilesTab } from './FilesTab.tsx'
import { useLaptopStatus } from './laptopStatus.ts'
import { PowerTab } from './PowerTab.tsx'
import { SettingsPanel } from './SettingsPanel.tsx'
import { StatePanel } from './StatePanel.tsx'
import { StatusBar } from './StatusBar.tsx'
import { TerminalTab } from './TerminalTab.tsx'

export type SessionServices = {
  conn: Connection
  transfers: Transfers
  save(blob: Blob, name: string): Promise<void>
  createTerminal: CreateTerminal
  viewport: Viewport
  clipboard: { readText(): Promise<string>; writeText(text: string): Promise<void> }
  schedule(task: () => void, ms: number): () => void
  onForget(): void
}

const TABS = [
  ['clipboard', 'Clipboard'],
  ['files', 'Files'],
  ['terminal', 'Terminal'],
  ['power', 'Power'],
] as const

type TabName = (typeof TABS)[number][0]

export function Session({ services }: { services: SessionServices }) {
  const { conn, transfers, viewport } = services
  const snapshot = useSyncExternalStore(conn.subscribe, conn.getSnapshot)
  const height = useSyncExternalStore(viewport.subscribe, viewport.height)
  const [tab, setTab] = useState<TabName>('clipboard')
  const [devicesOpen, setDevicesOpen] = useState(false)
  const connected = snapshot.status === 'connected'
  const laptop = useLaptopStatus(
    conn,
    snapshot.features?.includes('status') === true,
    connected,
    services.schedule,
  )

  useEffect(() => conn.onMessage((message) => transfers.handle(message)), [conn, transfers])

  useEffect(() => {
    if (connected) transfers.resume()
    else transfers.pause()
  }, [connected, transfers])

  const features = snapshot.features ?? []
  const hasDevices = ['devices', 'activity'].some((name) => features.includes(name))
  useEffect(() => {
    if (!connected) setDevicesOpen(false)
  }, [connected])

  const shown = (name: TabName) => connected && tab === name

  return (
    <div className="app" style={{ height: `${height}px` }}>
      {connected && <StatusBar snapshot={snapshot} laptop={laptop} onLock={() => conn.lock()} />}
      <StatePanel
        snapshot={snapshot}
        onUnlock={() => void conn.unlock()}
        onRetry={() => conn.start()}
      />
      {connected && (
        <div role="tablist" aria-label="Sections" className="tabs">
          {TABS.map(([name, label]) => (
            <button
              key={name}
              type="button"
              role="tab"
              id={`tab-${name}`}
              aria-selected={tab === name}
              aria-controls={`panel-${name}`}
              className="tab-button"
              onClick={() => setTab(name)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {TABS.map(([name, label]) => (
        <div
          key={name}
          role="tabpanel"
          id={`panel-${name}`}
          aria-label={label}
          hidden={!shown(name)}
          className="panel-area"
        >
          {name === 'clipboard' && (
            <ClipboardTab
              conn={conn}
              clipboard={services.clipboard}
              schedule={services.schedule}
              visible={shown('clipboard')}
              canOpenLinks={snapshot.features?.includes('link') === true}
            />
          )}
          {name === 'files' && <FilesTab transfers={transfers} save={services.save} />}
          {name === 'terminal' && (
            <TerminalTab
              conn={conn}
              createTerminal={services.createTerminal}
              viewport={viewport}
              clipboard={services.clipboard}
              visible={shown('terminal')}
            />
          )}
          {name === 'power' && <PowerTab conn={conn} />}
        </div>
      ))}
      <SettingsPanel
        onForget={services.onForget}
        onDevices={hasDevices && connected ? () => setDevicesOpen(true) : undefined}
      />
      {hasDevices && connected && devicesOpen && (
        <DevicesScreen conn={conn} features={features} onClose={() => setDevicesOpen(false)} />
      )}
    </div>
  )
}
