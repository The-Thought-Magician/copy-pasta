// The field that opens the phone keyboard holds one marker character, so that a Backspace has something to delete
// and the keyboard reports it. What follows the marker is what was typed and not yet put away.
export const MARK = '\u200b'

export type Edit = { backspaces: number; text: string }

// What the laptop must do to turn `sent` into `now`: delete the tail that changed, then type the new tail.
// A keyboard that is still composing a word may change what it showed before, so this is a diff, not an append.
export function diffInput(sent: string, now: string): Edit {
  const a = [...sent]
  const b = [...now]
  let same = 0
  while (same < a.length && same < b.length && a[same] === b[same]) same += 1
  return { backspaces: a.length - same, text: b.slice(same).join('') }
}

// The typed text in the field, and whether the marker itself was deleted (a Backspace past everything typed).
export function readField(value: string): { body: string; marker: boolean } {
  return value.startsWith(MARK)
    ? { body: value.slice(MARK.length), marker: true }
    : { body: value, marker: false }
}

// A character that can go out as a key with a modifier held, or undefined for one that can only be typed.
export function asKey(text: string): string | undefined {
  return /^[a-z0-9]$/i.test(text) ? text.toLowerCase() : undefined
}
