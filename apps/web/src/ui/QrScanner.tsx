import { useEffect, useRef } from 'react'
import { type Camera, CameraError } from '../camera.ts'

type Props = {
  camera: Camera
  onCode(text: string): void
  onProblem(kind: 'denied' | 'unavailable'): void
  pollMs?: number
}

export function QrScanner({ camera, onCode, onProblem, pollMs = 200 }: Props) {
  const video = useRef<HTMLVideoElement>(null)
  const callbacks = useRef({ onCode, onProblem })
  callbacks.current = { onCode, onProblem }

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setInterval> | undefined
    let stop: (() => void) | undefined
    camera.open().then(
      (session) => {
        stop = () => session.stop()
        const element = video.current
        if (!alive || !element) {
          stop()
          return
        }
        element.srcObject = session.stream
        void element.play()
        timer = setInterval(() => {
          const text = session.read(element)
          if (text === undefined) return
          clearInterval(timer)
          session.stop()
          callbacks.current.onCode(text)
        }, pollMs)
      },
      (error: unknown) => {
        if (alive)
          callbacks.current.onProblem(error instanceof CameraError ? error.kind : 'unavailable')
      },
    )
    return () => {
      alive = false
      clearInterval(timer)
      stop?.()
    }
  }, [camera, pollMs])

  return <video ref={video} className="camera" aria-label="Camera view" playsInline muted />
}
