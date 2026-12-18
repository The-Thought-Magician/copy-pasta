// The keys and modifiers the phone may press on the laptop. The laptop maps each name to a Windows key code.
export const MODIFIERS = ['ctrl', 'alt', 'shift', 'win'] as const
export const PLACES = ['documents', 'downloads', 'desktop', 'home'] as const

const NAMED = [
  'enter',
  'esc',
  'tab',
  'space',
  'backspace',
  'delete',
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
  'pageup',
  'pagedown',
  'win',
]
const FUNCTION = Array.from({ length: 12 }, (_, n) => `f${n + 1}`)
const LETTERS = Array.from({ length: 26 }, (_, n) => String.fromCharCode(97 + n))
const DIGITS = Array.from({ length: 10 }, (_, n) => String(n))

export const KEY_NAMES = [...NAMED, ...FUNCTION, ...LETTERS, ...DIGITS] as [string, ...string[]]

// A drive path or an absolute Linux path, without control characters. Network paths (\\host or //host) are refused.
export function isPath(text: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(text) && ![...text].some((c) => c.charCodeAt(0) < 32)
}
