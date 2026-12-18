import { fitsMessage } from './fits.ts'

// A phone shows the newest part of a terminal, so a long history is cut at the old end.
export const TEXT_LINES = 500

function withoutTrailingBlanks(lines: string[]): string[] {
  let end = lines.length
  while (end > 0 && lines[end - 1] === '') end -= 1
  return lines.slice(0, end)
}

// `capture-pane -p` ends every line, the last one too, with a newline.
export function captured(text: string): string[] {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

// The newest whole lines that are at most TEXT_LINES and fit one message, or undefined when not even the last one does.
export function newestText(lines: string[]): string | undefined {
  const kept = withoutTrailingBlanks(lines.map((line) => line.trimEnd())).slice(-TEXT_LINES)
  const joinFrom = (from: number) => kept.slice(from).join('\n')
  if (kept.length === 0) return ''
  if (!fitsMessage(joinFrom(kept.length - 1))) return undefined
  let low = 0
  let high = kept.length - 1
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (fitsMessage(joinFrom(middle))) high = middle
    else low = middle + 1
  }
  return joinFrom(low)
}

// `joined` is the pane with wrapped lines joined (capture-pane -J), `rows` the same pane row by row at full width
// (capture-pane -N). A joined line is made of the rows whose text, laid end to end, gives it, and the last of them may be
// padded with spaces. That tells which line covers a row without relying on any wrap flag.
export function lineAt(joined: string[], rows: string[], index: number): string | undefined {
  let at = 0
  for (const line of joined) {
    let rest = line
    for (;;) {
      const row = rows[at]
      if (row === undefined) return undefined
      at += 1
      if (row.startsWith(rest)) break
      if (!rest.startsWith(row)) return undefined
      rest = rest.slice(row.length)
    }
    if (index < at) return line.trimEnd()
  }
  return undefined
}
