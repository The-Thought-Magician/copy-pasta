type Events = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>

export function browserWake(
  win: Events,
  doc: Events & { visibilityState: DocumentVisibilityState },
): (callback: () => void) => () => void {
  return (callback) => {
    const onVisible = () => {
      if (doc.visibilityState === 'visible') callback()
    }
    win.addEventListener('online', callback)
    doc.addEventListener('visibilitychange', onVisible)
    return () => {
      win.removeEventListener('online', callback)
      doc.removeEventListener('visibilitychange', onVisible)
    }
  }
}
