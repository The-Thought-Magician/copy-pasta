import { useEffect, useMemo, useState } from 'react'
import type { Platform } from '../boot.ts'
import type { Camera } from '../camera.ts'
import type { PairResult } from '../net/pairing.ts'
import type { Credentials } from '../storage.ts'
import { InstallGate } from './InstallGate.tsx'
import { PairScreen } from './PairScreen.tsx'
import { Session, type SessionServices } from './Session.tsx'

type Props = {
  standalone: boolean
  platform: Platform
  initialCode: string | undefined
  credentials: Credentials | undefined
  camera: Camera
  pair(text: string, onCode: (code: string) => void): { done: Promise<PairResult>; cancel(): void }
  loadCredentials(): Promise<Credentials | undefined>
  startSession(credentials: Credentials): Omit<SessionServices, 'onForget'>
  forget(): Promise<void>
}

export function App(props: Props) {
  const [credentials, setCredentials] = useState(props.credentials)
  const [inBrowser, setInBrowser] = useState(false)
  const { startSession, forget } = props
  const session = useMemo(
    () => (credentials ? startSession(credentials) : undefined),
    [credentials, startSession],
  )

  useEffect(() => {
    session?.conn.start()
    return () => session?.conn.stop()
  }, [session])

  if (session) {
    const onForget = () => {
      session.conn.stop()
      forget().then(() => setCredentials(undefined))
    }
    return <Session services={{ ...session, onForget }} />
  }

  if (!props.standalone && !inBrowser) {
    return <InstallGate platform={props.platform} onContinue={() => setInBrowser(true)} />
  }

  return (
    <PairScreen
      initialCode={props.initialCode}
      camera={props.camera}
      pair={props.pair}
      onPaired={() => void props.loadCredentials().then(setCredentials)}
    />
  )
}
