import { useId, useState } from 'react'
import { ConfirmDialog } from './ConfirmDialog.tsx'

type Props = { onAdd(): void; onForget(): void }

export function LaptopsSection({ onAdd, onForget }: Props) {
  const [asking, setAsking] = useState(false)
  const headingId = useId()
  return (
    <section className="more-group" aria-labelledby={headingId}>
      <h2 id={headingId}>Laptops</h2>
      <button type="button" className="btn" onClick={onAdd}>
        Add a laptop
      </button>
      <p className="more-note">Only laptops on this copy-pasta address can be added.</p>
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
          This phone deletes the keys for this laptop only. The laptop still trusts this phone until
          you run copypasta revoke on it.
        </ConfirmDialog>
      )}
    </section>
  )
}
