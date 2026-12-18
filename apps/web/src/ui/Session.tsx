import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createIntentStore, type IntentStore } from '../intent.ts'
import type { Connection } from '../net/connection.ts'
import type { BrowserPush } from '../net/push.ts'
import type { Transfers } from '../net/transfers.ts'
import type { Shared } from '../share.ts'
import type { CreateTerminal } from '../terminal/xterm.ts'
import type { Viewport } from '../viewport.ts'
import { AskPrompt } from './AskPrompt.tsx'
import { ClipboardTab } from './ClipboardTab.tsx'
import { DevicesScreen } from './DevicesScreen.tsx'
import { EmptyState } from './EmptyState.tsx'
import { FilesTab } from './FilesTab.tsx'
import type { LaptopChoice } from './LaptopSwitcher.tsx'
import { LaptopsSection } from './LaptopsSection.tsx'
import { useLaptopStatus } from './laptopStatus.ts'
import { MoreTab } from './MoreTab.tsx'
import { NotifySettings } from './NotifySettings.tsx'
import { ScreenTab } from './ScreenTab.tsx'
import { ShareSheet } from './ShareSheet.tsx'
import { StatePanel } from './StatePanel.tsx'
import { TabBar } from './TabBar.tsx'
import { TerminalTab } from './TerminalTab.tsx'
import type { CommandStore } from './TerminalView.tsx'
import { TopBar } from './TopBar.tsx'
import { useAsks } from './useAsks.ts'
import { WaitingBanner, waitingText } from './WaitingBanner.tsx'

export type SessionServices = {
  conn: Connection
  transfers: Transfers
  save(blob: Blob, name: string): Promise<void>
  createTerminal: CreateTerminal
  viewport: Viewport
  clipboard: { readText(): Promise<string>; writeText(text: string): Promise<void> }
  schedule(task: () => void, ms: number): () => void
  // The saved commands of the selected laptop.
  commands: CommandStore
  laptops: { choices: LaptopChoice[]; selectedId: string; onSelect(id: string): void }
  // Something the phone's share menu handed over, waiting for one tap.
  share?: { item: Shared; now(): number; onSent(): void; onClose(): void } | undefined
  onAdd(): void
  onForget(): void
  // Notifications and the taps on them. Absent where the browser cannot do push.
  push?: BrowserPush | undefined
  intent?: IntentStore | undefined
}

const TABS = [
  ['clipboard', 'Clipboard'],
  ['files', 'Files'],
  ['terminal', 'Terminal'],
  ['screen', 'Screen'],
  ['more', 'More'],
] as const

type TabName = (typeof TABS)[number][0]

// The on-screen keyboard shrinks the viewport while a text field has focus. The tab bar then gives its room back.
const KEYBOARD_SHARE = 0.75

const typing = () =>
  document.activeElement instanceof HTMLElement &&
  (document.activeElement.matches('input, textarea') || document.activeElement.isContentEditable)

export function Session({ services }: { services: SessionServices }) {
  const { conn, transfers, viewport } = services
  const snapshot = useSyncExternalStore(conn.subscribe, conn.getSnapshot)
  const height = useSyncExternalStore(viewport.subscribe, viewport.height)
  const tallest = useRef(height)
  tallest.current = Math.max(tallest.current, height)
  const keyboard = height < tallest.current * KEYBOARD_SHARE && typing()
  const [tab, setTab] = useState<TabName>('clipboard')
  const [devicesOpen, setDevicesOpen] = useState(false)
  // The name of the page open in More, once it has pages; the waiting bar hides on the Approvals page.
  const [view, setView] = useState<string>()
  const connected = snapshot.status === 'connected'
  const intents = useMemo(() => services.intent ?? createIntentStore(), [services.intent])
  const intent = useSyncExternalStore(intents.subscribe, intents.get)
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
  const asks = useAsks(conn, intents, connected && features.includes('approve'))
  const hasDevices = ['devices', 'activity'].some((name) => features.includes(name))
  useEffect(() => {
    if (!connected) setDevicesOpen(false)
  }, [connected])

  // The Screen tab shows once the laptop listed what it can do. Without "screen" it only explains; an older laptop never sees a request for it.
  const listed = (name: string) => snapshot.features?.includes(name) === true
  const hasScreen = listed('screen')
  const tabs = TABS.filter(([name]) => name !== 'screen' || snapshot.features !== undefined)
  const current = tab
  // The name the laptop gave itself is the freshest one for the laptop in use.
  const choices = services.laptops.choices.map((choice) =>
    choice.id === services.laptops.selectedId && snapshot.host
      ? { ...choice, name: snapshot.host }
      : choice,
  )
  const shown = (name: TabName) => connected && current === name

  // A tap on a notification about a terminal shows the Terminal tab; the tab opens the terminal.
  useEffect(() => {
    if (connected && intent?.term) setTab('terminal')
  }, [connected, intent?.term])

  return (
    <div className="app" style={{ height: `${height}px` }}>
      <TopBar
        snapshot={snapshot}
        laptops={choices}
        selectedId={services.laptops.selectedId}
        onSelect={services.laptops.onSelect}
        onLock={() => conn.lock()}
        info={laptop}
      />
      {connected && (
        <WaitingBanner
          asks={asks.all}
          view={current === 'more' ? view : undefined}
          onReview={asks.review}
        />
      )}
      {!connected && (
        <div className="panel-area">
          <StatePanel
            snapshot={snapshot}
            onUnlock={() => void conn.unlock()}
            onRetry={() => conn.start()}
          />
          <LaptopsSection onAdd={services.onAdd} onForget={services.onForget} />
        </div>
      )}
      {tabs.map(([name, label]) => (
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
              commands={services.commands}
              laptopId={services.laptops.selectedId}
              visible={shown('terminal')}
              openId={intent?.term}
              onOpened={() => intents.done('term')}
            />
          )}
          {name === 'screen' && !hasScreen && (
            <EmptyState
              why="This laptop can't share its screen yet."
              next="Update copy-pasta on the laptop."
            />
          )}
          {name === 'screen' && hasScreen && (
            <ScreenTab
              conn={conn}
              visible={shown('screen')}
              laptopId={services.laptops.selectedId}
              schedule={services.schedule}
              canInput={listed('input')}
              canOpen={listed('open.path')}
              canUnlock={listed('unlock')}
              canLockState={listed('unlock.state')}
              canMonitors={listed('screen.monitors')}
              canLive={listed('screen.live')}
              canMods={listed('input.mods')}
            />
          )}
          {name === 'more' && (
            <MoreTab
              conn={conn}
              laptop={laptop}
              connected={connected}
              onView={setView}
              approvals={
                connected && listed('approve')
                  ? {
                      features,
                      asks,
                      onOpenTerminal: (term) => intents.set({ ...intent, term }),
                    }
                  : undefined
              }
              onAdd={services.onAdd}
              onForget={services.onForget}
              onDevices={hasDevices && connected ? () => setDevicesOpen(true) : undefined}
              notify={
                connected && listed('notify') ? (
                  <NotifySettings conn={conn} push={services.push} />
                ) : undefined
              }
            />
          )}
        </div>
      ))}
      {connected && listed('approve') && <AskPrompt conn={conn} asks={asks} />}
      {connected && !keyboard && (
        <TabBar<TabName>
          tabs={tabs}
          current={current}
          onSelect={setTab}
          badges={
            asks.all.length > 0
              ? { more: { count: asks.all.length, label: waitingText(asks.all.length) } }
              : undefined
          }
        />
      )}
      {services.share && (
        <ShareSheet
          item={services.share.item}
          laptopName={choices.find((c) => c.id === services.laptops.selectedId)?.name ?? ''}
          conn={conn}
          transfers={transfers}
          schedule={services.schedule}
          now={services.share.now}
          onSent={services.share.onSent}
          onClose={services.share.onClose}
        />
      )}
      {hasDevices && connected && devicesOpen && (
        <DevicesScreen conn={conn} features={features} onClose={() => setDevicesOpen(false)} />
      )}
    </div>
  )
}
