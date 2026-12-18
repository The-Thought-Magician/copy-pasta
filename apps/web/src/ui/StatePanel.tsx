import type { Problem, Snapshot } from '../net/connection.ts'

function problemText(problem: Problem): string {
  switch (problem.kind) {
    case 'cancelled':
      return 'Unlock was cancelled. Tap Unlock to try again.'
    case 'unsupported':
      return 'This browser cannot use passkeys. Open copy-pasta from the home screen.'
    case 'failed':
      return 'The passkey did not work. Tap Unlock to try again.'
    case 'agent':
      return `The laptop said: ${problem.message}`
  }
}

export function StatePanel({
  snapshot,
  onUnlock,
  onRetry,
}: {
  snapshot: Snapshot
  onUnlock(): void
  onRetry(): void
}) {
  switch (snapshot.status) {
    case 'connected':
      return null
    case 'connecting':
      return (
        <section className="empty">
          <h1>Reconnecting</h1>
          <p>Reaching your laptop.</p>
          <p className="empty-text">
            This app keeps trying by itself. If it takes long, check that the laptop is on and has a
            network connection.
          </p>
        </section>
      )
    case 'offline':
      return (
        <section className="empty">
          <h1>Laptop offline</h1>
          <p>Check that the laptop is on and the copy-pasta agent is running.</p>
          <p>This app connects by itself when the laptop is back.</p>
        </section>
      )
    case 'identity-failed':
      return (
        <section className="empty">
          <h1>Laptop not recognised</h1>
          <p>This laptop did not prove it is the one you paired, so the app stopped.</p>
          <p>If you reinstalled copy-pasta on it, use Forget this laptop below and pair again.</p>
        </section>
      )
    case 'unpaired':
      return (
        <section className="empty">
          <h1>This laptop no longer accepts this phone</h1>
          <p>The pairing expired or was removed on the laptop.</p>
          <p>Use Forget this laptop below and pair again, or try again if this may be temporary.</p>
          <button type="button" className="btn text" onClick={onRetry}>
            Try again
          </button>
        </section>
      )
    case 'locked':
      return (
        <section className="empty">
          <h1>Locked</h1>
          <p>Unlock with your passkey to use your laptop.</p>
          {snapshot.problem && <p role="alert">{problemText(snapshot.problem)}</p>}
          <button
            type="button"
            className="btn primary"
            disabled={snapshot.unlocking}
            onClick={onUnlock}
          >
            {snapshot.unlocking ? 'Unlocking' : 'Unlock'}
          </button>
        </section>
      )
  }
}
