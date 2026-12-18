export type Cell = { col: number; row: number }

export type Box = { left: number; top: number; width: number; height: number }

export type Span = { column: number; row: number; length: number }

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high)
}

// The screen is a grid of cells, so a point on it names one of them. A finger past an edge names the nearest cell.
export function cellAt(box: Box, cols: number, rows: number, x: number, y: number): Cell {
  if (cols < 1 || rows < 1) return { col: 0, row: 0 }
  const col = box.width > 0 ? Math.floor(((x - box.left) / box.width) * cols) : 0
  const row = box.height > 0 ? Math.floor(((y - box.top) / box.height) * rows) : 0
  return { col: clamp(col, 0, cols - 1), row: clamp(row, 0, rows - 1) }
}

// xterm takes a selection as one cell and a count of cells, and the count runs on past the end of the row.
// The start is the earlier end, so dragging in either direction selects the same text.
export function span(anchor: Cell, focus: Cell, cols: number): Span {
  if (cols < 1) return { column: 0, row: 0, length: 1 }
  const start = anchor.row * cols + anchor.col
  const end = focus.row * cols + focus.col
  const first = Math.min(start, end)
  return {
    column: first % cols,
    row: Math.floor(first / cols),
    length: Math.abs(end - start) + 1,
  }
}
