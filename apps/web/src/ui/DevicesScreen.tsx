import {
  type AgentMessage,
  describeAction,
  FEATURE_ACTIVITY,
  FEATURE_DEVICES,
  FEATURE_MANAGE,
} from '@copy-pasta/protocol'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { Connection } from '../net/connection.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { EmptyState } from './EmptyState.tsx'
import { errorText } from './errors.ts'

type DeviceList = Extract<AgentMessage, { t: 'dev.list' }>
type Device = DeviceList['devices'][number]
type Entry = Extract<AgentMessage, { t: 'activity.list' }>['entries'][number]
type Pending = { kind: 'disconnect' | 'remove'; device: Device }

// The time as the phone shows it: its own time zone, unless a test names one.
export function formatWhen(ms: number, timeZone?: string): string {
  return new Date(ms).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
    ...(timeZone === undefined ? {} : { timeZone }),
  })
}

// The log has no ids, so an entry is named by what it says and how often that was said before it.
function keyed(entries: Entry[]): { entry: Entry; key: string }[] {
  const counts = new Map<string, number>()
  return entries.map((entry) => {
    const base = `${entry.at}-${entry.id}-${entry.action}-${entry.detail}`
    const before = counts.get(base) ?? 0
    counts.set(base, before + 1)
    return { entry, key: `${base}-${before}` }
  })
}

function state(device: Device): string {
  if (!device.online) return 'Offline'
  return device.unlocked ? 'Online, unlocked' : 'Online, locked'
}

type Props = { conn: Connection; features: readonly string[]; onClose(): void }

export function DevicesScreen({ conn, features, onClose }: Props) {
  const showDevices = features.includes(FEATURE_DEVICES)
  const showActivity = features.includes(FEATURE_ACTIVITY)
  const manageable = features.includes(FEATURE_MANAGE)
  const [list, setList] = useState<DeviceList | undefined>()
  const [entries, setEntries] = useState<Entry[] | undefined>()
  const [filter, setFilter] = useState('')
  const [pending, setPending] = useState<Pending | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const filterId = useId()

  const alive = useRef(true)
  const latest = useRef(0)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const loadDevices = useCallback(async () => {
    if (!showDevices) return
    try {
      const reply = await conn.request((re) => ({ t: 'dev.get', re }))
      if (alive.current && reply.t === 'dev.list') setList(reply)
    } catch (error) {
      if (alive.current) setProblem(errorText(error))
    }
  }, [conn, showDevices])

  const loadActivity = useCallback(async () => {
    if (!showActivity) return
    latest.current += 1
    const mine = latest.current
    try {
      const reply = await conn.request((re) => ({
        t: 'activity.get',
        re,
        ...(filter === '' ? {} : { device: filter }),
      }))
      if (alive.current && mine === latest.current && reply.t === 'activity.list') {
        setEntries(reply.entries)
      }
    } catch (error) {
      if (alive.current) setProblem(errorText(error))
    }
  }, [conn, showActivity, filter])

  useEffect(() => {
    void loadDevices()
  }, [loadDevices])

  useEffect(() => {
    void loadActivity()
  }, [loadActivity])

  const reload = useCallback(() => {
    void loadDevices()
    void loadActivity()
  }, [loadDevices, loadActivity])

  const confirm = useCallback(
    async ({ kind, device }: Pending) => {
      setPending(undefined)
      try {
        await conn.request((re) =>
          kind === 'disconnect'
            ? { t: 'dev.disconnect', re, id: device.id }
            : { t: 'dev.remove', re, id: device.id },
        )
        setProblem(undefined)
      } catch (error) {
        setProblem(errorText(error))
      }
      reload()
    },
    [conn, reload],
  )

  const me = list?.devices.find((device) => device.id === list.self)
  const canManage = manageable && me?.owner === true
  // Without the device list, the filter offers the devices that appear in the log.
  const choices: { id: string; name: string }[] = list
    ? list.devices
    : [...new Map((entries ?? []).map((entry) => [entry.id, entry.name])).entries()].map(
        ([id, name]) => ({ id, name }),
      )

  return (
    <section className="devices-screen" aria-label="Devices">
      <div className="nav-bar">
        <button type="button" className="btn text" onClick={onClose}>
          Back
        </button>
        <button type="button" className="btn text" onClick={reload}>
          Refresh
        </button>
      </div>
      {problem && (
        <div className="empty">
          <p role="alert">{problem}</p>
          <p className="empty-text">Tap Refresh to try again, or Back to return.</p>
        </div>
      )}
      {showDevices && (
        <section className="group">
          <h2 className="group-title">Devices</h2>
          {list === undefined ? (
            <p className="group-note">Loading.</p>
          ) : (
            <ul className="list device-list">
              {list.devices.map((device) => (
                <li key={device.id} className="device list-pad">
                  <p className="device-name">
                    {device.name}
                    {device.id === list.self && <span className="device-tag">This device</span>}
                    {device.owner && <span className="device-tag">Owner</span>}
                  </p>
                  <p className="device-line">{state(device)}</p>
                  <p className="device-line">
                    {device.seen === null
                      ? 'Last seen unknown'
                      : `Last seen ${formatWhen(device.seen)}`}
                  </p>
                  <p className="device-line">ID {device.id.slice(0, 8)}</p>
                  {canManage && device.id !== list.self && (
                    <div className="row">
                      {device.online && (
                        <button
                          type="button"
                          className="btn text"
                          aria-label={`Disconnect ${device.name}`}
                          onClick={() => setPending({ kind: 'disconnect', device })}
                        >
                          Disconnect
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn text danger"
                        aria-label={`Remove ${device.name}`}
                        onClick={() => setPending({ kind: 'remove', device })}
                      >
                        Remove
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {showActivity && (
        <section className="group">
          <h2 className="group-title">Activity</h2>
          <div className="list">
            <div className="list-pad field">
              <label htmlFor={filterId}>Show activity of</label>
              <select
                id={filterId}
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              >
                <option value="">All devices</option>
                {choices.map((choice) => (
                  <option key={choice.id} value={choice.id}>
                    {choice.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {entries === undefined ? (
            <p className="group-note">Loading.</p>
          ) : entries.length === 0 ? (
            <EmptyState
              title="Nothing has been logged yet."
              text="What the paired phones do on this laptop is listed here as it happens."
              next="Use the app, then tap Refresh."
            />
          ) : (
            <ol className="list activity-list">
              {keyed(entries).map(({ entry, key }) => (
                <li key={key} className="activity-item list-pad">
                  <span className="activity-time">{formatWhen(entry.at)}</span>
                  <span>
                    {entry.name} {describeAction(entry.action, entry.detail)}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
      {pending && (
        <ConfirmDialog
          title={`${pending.kind === 'disconnect' ? 'Disconnect' : 'Remove'} ${pending.device.name}?`}
          confirmLabel={pending.kind === 'disconnect' ? 'Disconnect' : 'Remove'}
          onConfirm={() => void confirm(pending)}
          onCancel={() => setPending(undefined)}
        >
          {pending.kind === 'disconnect'
            ? 'It is cut off at once and must unlock again before it can do anything.'
            : 'The laptop forgets it at once. It has to be paired again to be used.'}
        </ConfirmDialog>
      )}
    </section>
  )
}
