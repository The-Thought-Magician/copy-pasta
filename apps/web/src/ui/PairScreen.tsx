import { useRef, useState } from 'react'
import type { Camera } from '../camera.ts'
import type { PairFailure, PairResult } from '../net/pairing.ts'
import { QrScanner } from './QrScanner.tsx'

type Props = {
  initialCode: string | undefined
  camera: Camera
  pair(text: string, onCode: (code: string) => void): { done: Promise<PairResult>; cancel(): void }
  onPaired(): void
  // Set when adding another laptop, so the user can go back to the one they were using.
  onCancel?: (() => void) | undefined
  notice?: string | undefined
}

const FAILURES: Record<Exclude<PairFailure, 'cancelled'>, string> = {
  invalid: 'That code is not valid. Run copypasta pair again and use the new code.',
  expired: 'That code has expired. Run copypasta pair on the laptop to get a new one.',
  elsewhere:
    'That code is for a different copy-pasta address. This app can only pair laptops that use this same address.',
  'passkey-cancelled': 'The passkey was cancelled. Tap Pair to try again.',
  'passkey-failed': 'The passkey could not be created. Try again.',
  unsupported: 'This browser cannot create passkeys. Open copy-pasta from the home screen.',
  refused: 'The laptop refused this phone. If that was a mistake, run copypasta pair again.',
  offline: 'The laptop is offline. Check that it is on and the copy-pasta agent is running.',
  connection: 'Could not reach the laptop. Check your connection and try again.',
  storage: 'Could not save the pairing on this phone. Free some space and try again.',
  failed: 'Pairing failed. Run copypasta pair again and retry.',
}

const CAMERA_PROBLEMS = {
  denied:
    'Camera access was denied. Allow the camera in your browser settings, or paste the code instead.',
  unavailable: 'No camera is available. Paste the code instead.',
}

type View =
  | { kind: 'form' }
  | { kind: 'working'; checkCode: string | undefined }
  | { kind: 'error'; reason: Exclude<PairFailure, 'cancelled'> }

function spaced(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`
}

export function PairScreen({ initialCode, camera, pair, onPaired, onCancel, notice }: Props) {
  const [code, setCode] = useState(initialCode ?? '')
  const [scanning, setScanning] = useState(false)
  const [scanned, setScanned] = useState(false)
  const [cameraProblem, setCameraProblem] = useState<keyof typeof CAMERA_PROBLEMS | undefined>()
  const [view, setView] = useState<View>({ kind: 'form' })
  const running = useRef<{ cancel(): void } | undefined>(undefined)

  function start() {
    setView({ kind: 'working', checkCode: undefined })
    const run = pair(code.trim(), (checkCode) => setView({ kind: 'working', checkCode }))
    running.current = run
    run.done.then((result) => {
      if (result.ok) onPaired()
      else if (result.reason === 'cancelled') setView({ kind: 'form' })
      else setView({ kind: 'error', reason: result.reason })
    })
  }

  if (view.kind === 'working') {
    return (
      <main className="panel">
        <h1>Pair with your laptop</h1>
        {view.checkCode ? (
          <>
            <fieldset className="check">
              <legend>Check code</legend>
              <span className="code">{spaced(view.checkCode)}</span>
            </fieldset>
            <p>Check that your laptop shows the same code</p>
            <p role="status">Waiting for you to approve it on the laptop.</p>
          </>
        ) : (
          <p role="status">Creating your passkey. Follow the prompt on your phone.</p>
        )}
        <button type="button" className="btn" onClick={() => running.current?.cancel()}>
          Cancel
        </button>
      </main>
    )
  }

  if (view.kind === 'error') {
    return (
      <main className="panel">
        <h1>Pairing did not finish</h1>
        <p role="alert">{FAILURES[view.reason]}</p>
        <button type="button" className="btn primary" onClick={() => setView({ kind: 'form' })}>
          Try again
        </button>
      </main>
    )
  }

  return (
    <main className="panel">
      <h1>{onCancel ? 'Add a laptop' : 'Pair with your laptop'}</h1>
      {notice && <p role="status">{notice}</p>}
      {onCancel && (
        <p>The laptop must use this same copy-pasta address. Your other laptops stay paired.</p>
      )}
      <p>
        On the laptop run <code>copypasta pair</code>, then scan the QR code it shows or paste the
        code.
      </p>
      {scanning ? (
        <>
          <QrScanner
            camera={camera}
            onCode={(text) => {
              setCode(text)
              setScanned(true)
              setScanning(false)
            }}
            onProblem={(kind) => {
              setCameraProblem(kind)
              setScanning(false)
            }}
          />
          <button type="button" className="btn" onClick={() => setScanning(false)}>
            Stop scanning
          </button>
        </>
      ) : (
        <button
          type="button"
          className="btn"
          onClick={() => {
            setCameraProblem(undefined)
            setScanned(false)
            setScanning(true)
          }}
        >
          Scan QR code
        </button>
      )}
      {cameraProblem && <p role="alert">{CAMERA_PROBLEMS[cameraProblem]}</p>}
      <label className="field">
        Pairing code
        <textarea
          value={code}
          rows={3}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => setCode(event.target.value)}
        />
      </label>
      {scanned && <p>Code scanned. Tap Pair to continue.</p>}
      <button type="button" className="btn primary" disabled={!code.trim()} onClick={start}>
        Pair
      </button>
      {onCancel && (
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      )}
    </main>
  )
}
