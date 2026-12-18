import type { Mode } from './gestures.ts'

// What the person chose for the Screen tab, kept once on this phone.
const MODE_KEY = 'copy-pasta:screen-mode'
const TIP_KEY = 'copy-pasta:screen-tip'

function store(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

function read(key: string): string | null {
  try {
    return store()?.getItem(key) ?? null
  } catch {
    return null
  }
}

function write(key: string, value: string): void {
  try {
    store()?.setItem(key, value)
  } catch {
    // A phone that cannot keep it just asks again next time.
  }
}

export const loadMode = (): Mode => (read(MODE_KEY) === 'touch' ? 'touch' : 'trackpad')
export const saveMode = (mode: Mode): void => write(MODE_KEY, mode)

export const tipSeen = (): boolean => read(TIP_KEY) === 'seen'
export const saveTipSeen = (): void => write(TIP_KEY, 'seen')
