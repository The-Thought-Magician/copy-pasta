const PREFIX = '#pair='

export function takePairingCode(
  location: { hash: string; pathname: string; search: string },
  history: { replaceState(state: null, title: string, url: string): void },
): string | undefined {
  if (!location.hash.startsWith(PREFIX)) return undefined
  history.replaceState(null, '', location.pathname + location.search)
  return location.hash.slice(PREFIX.length)
}

export function isStandalone(win: {
  navigator: object
  matchMedia(query: string): { matches: boolean }
}): boolean {
  const iosStandalone = 'standalone' in win.navigator && win.navigator.standalone === true
  return iosStandalone || win.matchMedia('(display-mode: standalone)').matches
}

export type Platform = 'ios' | 'android' | 'other'

export function detectPlatform(userAgent: string): Platform {
  if (/iPhone|iPad|iPod/.test(userAgent)) return 'ios'
  return /Android/.test(userAgent) ? 'android' : 'other'
}
