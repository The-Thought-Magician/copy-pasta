export const KEY_ROW = [
  { name: 'Esc', label: 'Esc', send: '\u001b' },
  { name: 'Tab', label: 'Tab', send: '\t' },
  { name: 'Up', label: '↑', send: '\u001b[A' },
  { name: 'Down', label: '↓', send: '\u001b[B' },
  { name: 'Left', label: '←', send: '\u001b[D' },
  { name: 'Right', label: '→', send: '\u001b[C' },
  { name: 'Pipe', label: '|', send: '|' },
  { name: 'Slash', label: '/', send: '/' },
  { name: 'Tilde', label: '~', send: '~' },
  { name: 'Dash', label: '-', send: '-' },
] as const

const LOWER_A = 97
const LOWER_Z = 122
const AT = 64
const UNDERSCORE = 95
const CASE_GAP = 32

export function applyCtrl(data: string): string {
  if (data.length !== 1) return data
  let code = data.charCodeAt(0)
  if (code >= LOWER_A && code <= LOWER_Z) code -= CASE_GAP
  return code >= AT && code <= UNDERSCORE ? String.fromCharCode(code - AT) : data
}

const PIECE_BYTES = 32_768

const encoder = new TextEncoder()

// One message may carry 64 KiB of UTF-8, so long input goes out in pieces that never split a surrogate pair.
export function splitInput(data: string): string[] {
  const pieces: string[] = []
  let piece = ''
  let size = 0
  for (const character of data) {
    const bytes = encoder.encode(character).length
    if (size + bytes > PIECE_BYTES) {
      pieces.push(piece)
      piece = ''
      size = 0
    }
    piece += character
    size += bytes
  }
  if (piece) pieces.push(piece)
  return pieces
}

// Alt+F12: tmux.conf binds it to leave copy mode and to do nothing otherwise, so it is safe to send at any time.
export const LEAVE_SCROLLBACK = '\u001b[24;3~'

const MOUSE_REPORT = /^\[(<\d+;\d+;\d+[Mm]|M[\s\S]{3})$/

// What xterm sends for a wheel step or a tap while the shell has the mouse on: SGR, or the older X10 form.
export function isMouseReport(data: string): boolean {
  return data.startsWith('\u001b') && MOUSE_REPORT.test(data.slice(1))
}
