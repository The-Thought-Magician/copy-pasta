import { type ReactNode, useState } from 'react'
import { ConfirmDialog } from './ConfirmDialog.tsx'

export function SettingsPanel({
  onForget,
  onDevices,
  children,
}: {
  onForget(): void
  onDevices?: (() => void) | undefined
  children?: ReactNode
}) {
  const [asking, setAsking] = useState(false)
  return (
    <details className="settings">
      <summary>Settings</summary>
      {onDevices && (
        <button type="button" className="btn" onClick={onDevices}>
          Devices and activity
        </button>
      )}
      {children}
      <button type="button" className="btn danger" onClick={() => setAsking(true)}>
        Forget this laptop
      </button>
      {asking && (
        <ConfirmDialog
          title="Forget this laptop?"
          confirmLabel="Forget"
          onConfirm={onForget}
          onCancel={() => setAsking(false)}
        >
          This phone deletes its pairing and its keys. The laptop still trusts this phone until you
          also run copypasta revoke on the laptop.
        </ConfirmDialog>
      )}
    </details>
  )
}
