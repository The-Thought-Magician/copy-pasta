import { useId, useState, useSyncExternalStore } from 'react'
import { TooLargeError, type Transfers, type TransferView } from '../net/transfers.ts'
import { EmptyState } from './EmptyState.tsx'

type Props = { transfers: Transfers; save(blob: Blob, name: string): Promise<void> }

const KB = 1024
const MB = KB * 1024

function size(bytes: number): string {
  if (bytes >= MB) return `${(bytes / MB).toFixed(1)} MB`
  if (bytes >= KB) return `${(bytes / KB).toFixed(1)} KB`
  return `${bytes} B`
}

const REASONS: Record<string, string> = {
  hash: 'the file arrived damaged. Send it again.',
  io: 'the file could not be read or stored.',
  protocol: 'the laptop and phone disagreed. Send it again.',
}

function ended(label: string, reason: string | undefined, known: boolean): string {
  if (!reason) return label
  return `${label}: ${known ? (REASONS[reason] ?? reason) : reason}`
}

function Row({
  item,
  transfers,
  onSave,
}: {
  item: TransferView
  transfers: Transfers
  onSave(blob: Blob, name: string): void
}) {
  const sending = item.direction === 'send'
  const blob = item.blob
  return (
    <li className="transfer">
      <strong>{item.name}</strong>
      {item.status === 'offered' && (
        <>
          <p>The laptop wants to send you this file, {size(item.size)}.</p>
          <div className="row">
            <button
              type="button"
              className="btn text"
              aria-label={`Accept ${item.name}`}
              onClick={() => transfers.accept(item.id)}
            >
              Accept
            </button>
            <button
              type="button"
              className="btn text"
              aria-label={`Decline ${item.name}`}
              onClick={() => transfers.decline(item.id)}
            >
              Decline
            </button>
          </div>
        </>
      )}
      {item.status === 'waiting' && (
        <>
          <p>Waiting for its turn. It starts by itself.</p>
          <button
            type="button"
            className="btn text"
            aria-label={`Cancel ${item.name}`}
            onClick={() => transfers.cancel(item.id)}
          >
            Cancel
          </button>
        </>
      )}
      {(item.status === 'active' || item.status === 'paused') && (
        <>
          <p>
            {item.status === 'paused'
              ? 'Waiting for the connection. It will carry on by itself.'
              : `${sending ? 'Sending' : 'Receiving'}, ${size(item.progress)} of ${size(item.size)}`}
          </p>
          <progress
            aria-label={`${item.name} progress`}
            value={item.progress}
            max={item.size || 1}
          />
          <button
            type="button"
            className="btn text"
            aria-label={`Cancel ${item.name}`}
            onClick={() => transfers.cancel(item.id)}
          >
            Cancel
          </button>
        </>
      )}
      {item.status === 'done' && <p>{sending ? 'Sent' : 'Received'}</p>}
      {item.status === 'done' && !sending && blob && (
        <button
          type="button"
          className="btn text"
          aria-label={`Save ${item.name}`}
          onClick={() => onSave(blob, item.name)}
        >
          Save
        </button>
      )}
      {item.status === 'cancelled' && <p>{ended('Cancelled', item.reason, false)}</p>}
      {item.status === 'failed' && <p>{ended('Failed', item.reason, true)}</p>}
    </li>
  )
}

export function FilesTab({ transfers, save }: Props) {
  const items = useSyncExternalStore(transfers.subscribe, transfers.getSnapshot)
  const [problem, setProblem] = useState<string | undefined>()
  const inputId = useId()

  async function pick(files: File[]) {
    setProblem(undefined)
    for (const file of files) {
      try {
        await transfers.sendFile(file)
      } catch (error) {
        setProblem(
          error instanceof TooLargeError
            ? `${file.name} is larger than 100 MB, so it was not sent.`
            : `Could not read ${file.name}.`,
        )
      }
    }
  }

  async function saveItem(blob: Blob, name: string) {
    try {
      await save(blob, name)
    } catch {
      setProblem(`Could not save ${name}.`)
    }
  }

  return (
    <section className="tab">
      <div className="field">
        <input
          id={inputId}
          className="visually-hidden"
          type="file"
          multiple
          onChange={(event) => {
            const files = [...(event.target.files ?? [])]
            event.target.value = ''
            void pick(files)
          }}
        />
        <label htmlFor={inputId} className="btn primary block">
          Choose files
        </label>
        <p className="hint">Up to 100 MB each.</p>
      </div>
      {problem && <p role="alert">{problem}</p>}
      {items.length === 0 ? (
        <EmptyState
          title="No files yet."
          text="Files you send to the laptop, and files it offers you, are listed here."
          next="Tap Choose files to send one."
        />
      ) : (
        <ul className="list transfers">
          {items.map((item) => (
            <Row key={item.id} item={item} transfers={transfers} onSave={saveItem} />
          ))}
        </ul>
      )}
    </section>
  )
}
