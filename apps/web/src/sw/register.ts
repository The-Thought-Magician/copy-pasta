type Navigator = {
  serviceWorker?: { register(url: string): Promise<{ update(): Promise<unknown> }> }
}

type Doc = EventTarget & { visibilityState: DocumentVisibilityState }

export async function registerServiceWorker(nav: Navigator, doc: Doc): Promise<void> {
  if (!nav.serviceWorker) return
  try {
    const registration = await nav.serviceWorker.register('/sw.js')
    doc.addEventListener('visibilitychange', () => {
      if (doc.visibilityState === 'visible') void registration.update()
    })
  } catch {
    // The app works without a worker; it just cannot start offline.
  }
}
