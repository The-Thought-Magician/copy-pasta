export const KEY_ROW = [
  { name: 'Esc', label: 'Esc', send: '\u001b' },
  { name: 'Tab', label: 'Tab', send: '\t' },
  { name: 'Enter', label: 'Enter', send: '\r' },
  { name: 'Left', label: '←', send: '\u001b[D' },
  { name: 'Down', label: '↓', send: '\u001b[B' },
  { name: 'Up', label: '↑', send: '\u001b[A' },
  { name: 'Right', label: '→', send: '\u001b[C' },
  { name: 'Slash', label: '/', send: '/' },
  { name: 'Pipe', label: '|', send: '|' },
] as const

export type Modifiers = { ctrl: boolean; alt: boolean; shift: boolean }

export const NO_MODIFIERS: Modifiers = { ctrl: false, alt: false, shift: false }

// Shown in place of the arrows while Ctrl is on; each one sends its control code.
export const CTRL_KEYS = ['C', 'D', 'Z', 'L', 'R', 'O', 'U'] as const

const LOWER_A = 97
const LOWER_Z = 122
const AT = 64
const UNDERSCORE = 95
const CASE_GAP = 32
const ESC = '\u001b'
const ARROW = new RegExp(`^${ESC}(?:\\[|O)([ABCD])$`)

function controlCode(text: string): string {
  if (text === ' ') return '\u0000'
  let code = text.charCodeAt(0)
  if (code >= LOWER_A && code <= LOWER_Z) code -= CASE_GAP
  return code >= AT && code <= UNDERSCORE ? String.fromCharCode(code - AT) : text
}

// What the held modifiers make of one input: a key, a phone-keyboard character, or a paste piece.
export function applyModifiers(data: string, modifiers: Modifiers): string {
  if (isTerminalReport(data)) return data
  const arrow = ARROW.exec(data)
  if (arrow) {
    const code = 1 + (modifiers.shift ? 1 : 0) + (modifiers.alt ? 2 : 0) + (modifiers.ctrl ? 4 : 0)
    return code === 1 ? data : `${ESC}[1;${code}${arrow[1]}`
  }
  if (data === '\t' && modifiers.shift) return `${ESC}[Z`
  if ([...data].length !== 1) return data
  let out = data
  if (modifiers.shift && /^[a-z]$/.test(out)) out = out.toUpperCase()
  if (modifiers.ctrl) out = controlCode(out)
  if (modifiers.alt) out = ESC + out
  return out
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

const REPORT = /^\[(?:<\d+;\d+;\d+[Mm]|M[\s\S]{3}|[IO]|[?>][\d;]*c|\??\d+;\d+R|0n)$/

// What xterm itself sends, not the owner: a wheel step or tap while the shell has the mouse on (SGR or X10),
// focus in and out, device attributes, and cursor position replies.
export function isTerminalReport(data: string): boolean {
  return data.startsWith('\u001b') && REPORT.test(data.slice(1))
}
