import { clampFont, DEFAULT_FONT } from './gestures.ts'

// The font size the person pinched to, remembered for each laptop on this phone.
const KEY = 'copy-pasta:termfont:'

function store(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

export function loadFont(laptopId: string): number {
  let saved: string | null | undefined
  try {
    saved = store()?.getItem(KEY + laptopId)
  } catch {
    return DEFAULT_FONT
  }
  const size = Number(saved)
  return saved && Number.isFinite(size) ? clampFont(size) : DEFAULT_FONT
}

export function saveFont(laptopId: string, size: number): void {
  try {
    store()?.setItem(KEY + laptopId, String(clampFont(size)))
  } catch {
    // A phone that cannot keep it starts at the default size next time.
  }
}
