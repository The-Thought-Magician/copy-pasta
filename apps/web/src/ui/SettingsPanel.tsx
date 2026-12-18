import { type ReactNode, useState } from 'react'
import { ConfirmDialog } from './ConfirmDialog.tsx'

export function SettingsPanel({
  onForget,
  onDevices,
  onAdd,
  children,
}: {
  onForget(): void
  onAdd(): void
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
      <button type="button" className="btn" onClick={onAdd}>
        Add a laptop
      </button>
      <p className="settings-note">
        A laptop you add must use this same copy-pasta address. A laptop on another copy-pasta
        deployment cannot be added here.
      </p>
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
          This phone deletes the pairing and keys of this laptop only; other laptops stay. The
          laptop still trusts this phone until you also run copypasta revoke on the laptop.
        </ConfirmDialog>
      )}
    </details>
  )
}
