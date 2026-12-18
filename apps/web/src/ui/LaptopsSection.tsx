import { useId, useState } from 'react'
import { ConfirmDialog } from './ConfirmDialog.tsx'

type Props = { onAdd(): void; onForget(): void }

export function LaptopsSection({ onAdd, onForget }: Props) {
  const [asking, setAsking] = useState(false)
  const headingId = useId()
  return (
    <section className="group" aria-labelledby={headingId}>
      <h2 id={headingId} className="group-title">
        Laptops
      </h2>
      <div className="list">
        <button type="button" className="list-row action" onClick={onAdd}>
          Add a laptop
        </button>
        <button type="button" className="list-row danger" onClick={() => setAsking(true)}>
          Forget this laptop
        </button>
      </div>
      <p className="group-note">
        Only laptops on this copy-pasta address can be added. With one laptop paired, this phone
        shows just that one. Add another to switch between them from the top bar.
      </p>
      {asking && (
        <ConfirmDialog
          title="Forget this laptop?"
          confirmLabel="Forget"
          onConfirm={onForget}
          onCancel={() => setAsking(false)}
        >
          This phone deletes the keys for this laptop only. The laptop still trusts this phone until
          you run copypasta revoke on it.
        </ConfirmDialog>
      )}
    </section>
  )
}
