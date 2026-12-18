import type { PhoneMessage } from '@copy-pasta/protocol'
import { useState } from 'react'

type Build = (re: string) => Extract<PhoneMessage, { re: string }>

type Props = {
  send(build: Build, success: string): Promise<boolean>
}

// Shown only when the laptop listed "unlock": the Windows helper is installed and a PIN is stored.
// The phone sends no PIN; the laptop types its own. The agent refuses a device that is not the owner device.
export function ScreenUnlock({ send }: Props) {
  const [busy, setBusy] = useState(false)

  async function unlock() {
    setBusy(true)
    await send((re) => ({ t: 'desk.unlock', re }), 'The laptop is unlocked.')
    setBusy(false)
  }

  return (
    <div className="row desk-unlock">
      <button type="button" className="btn" disabled={busy} onClick={() => void unlock()}>
        {busy ? 'Unlocking' : 'Unlock laptop'}
      </button>
      <span className="hint">Types the stored PIN on the lock screen.</span>
    </div>
  )
}
