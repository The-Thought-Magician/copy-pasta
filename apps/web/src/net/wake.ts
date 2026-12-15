type Events = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>

// The callback gets how long the app was hidden, in milliseconds (0 when unknown or when the network came back).
export function browserWake(
  win: Events,
  doc: Events & { visibilityState: DocumentVisibilityState },
  now: () => number,
): (callback: (hiddenMs: number) => void) => () => void {
  return (callback) => {
    let hiddenAt: number | undefined
    const onOnline = () => callback(0)
    const onVisibility = () => {
      if (doc.visibilityState === 'hidden') {
        hiddenAt = now()
        return
      }
      callback(hiddenAt === undefined ? 0 : now() - hiddenAt)
      hiddenAt = undefined
    }
    win.addEventListener('online', onOnline)
    doc.addEventListener('visibilitychange', onVisibility)
    return () => {
      win.removeEventListener('online', onOnline)
      doc.removeEventListener('visibilitychange', onVisibility)
    }
  }
}
