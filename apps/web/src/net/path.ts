import type { PathName } from '@copy-pasta/protocol'

export type { PathName }

// How the phone and the laptop talk right now: over the relay, straight between them, or through a TURN server.
let current: PathName = 'relay'
const listeners = new Set<() => void>()

export const getPath = (): PathName => current

export function subscribePath(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function setPath(path: PathName): void {
  if (path === current) return
  current = path
  for (const listener of listeners) listener()
}

// True on the direct path and through TURN, where a larger or faster picture is worth sending.
export function isFastPath(): boolean {
  return current !== 'relay'
}
