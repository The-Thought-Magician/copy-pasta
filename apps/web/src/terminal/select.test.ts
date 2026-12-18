import { describe, expect, it } from 'vitest'
import { cellAt, span } from './select.ts'

// Ten pixels a column and seventeen a row, which is roughly what a phone shows.
const box = { left: 10, top: 20, width: 400, height: 340 }
const COLS = 40
const ROWS = 20

describe('cellAt', () => {
  it('names the cell under the point', () => {
    expect(cellAt(box, COLS, ROWS, 10, 20)).toEqual({ col: 0, row: 0 })
    expect(cellAt(box, COLS, ROWS, 19, 36)).toEqual({ col: 0, row: 0 })
    expect(cellAt(box, COLS, ROWS, 20, 37)).toEqual({ col: 1, row: 1 })
    expect(cellAt(box, COLS, ROWS, 409, 359)).toEqual({ col: 39, row: 19 })
  })

  it('takes a point past the edge as the nearest cell', () => {
    expect(cellAt(box, COLS, ROWS, -500, -500)).toEqual({ col: 0, row: 0 })
    expect(cellAt(box, COLS, ROWS, 5000, 5000)).toEqual({ col: 39, row: 19 })
  })

  it('does not divide by a screen it has not measured', () => {
    const unmeasured = { left: 0, top: 0, width: 0, height: 0 }
    expect(cellAt(unmeasured, COLS, ROWS, 100, 100)).toEqual({ col: 0, row: 0 })
    expect(cellAt(box, 0, 0, 100, 100)).toEqual({ col: 0, row: 0 })
  })
})

describe('span', () => {
  it('counts the cells between two of them', () => {
    expect(span({ col: 5, row: 2 }, { col: 9, row: 4 }, COLS)).toEqual({
      column: 5,
      row: 2,
      length: 85,
    })
  })

  it('starts at the earlier end, so a drag either way selects the same text', () => {
    expect(span({ col: 9, row: 4 }, { col: 5, row: 2 }, COLS)).toEqual({
      column: 5,
      row: 2,
      length: 85,
    })
  })

  it('carries on over a line end', () => {
    expect(span({ col: 39, row: 0 }, { col: 0, row: 1 }, COLS)).toEqual({
      column: 39,
      row: 0,
      length: 2,
    })
  })

  it('selects the one cell of a tap', () => {
    expect(span({ col: 3, row: 1 }, { col: 3, row: 1 }, COLS)).toEqual({
      column: 3,
      row: 1,
      length: 1,
    })
  })

  it('does not divide by a terminal with no columns', () => {
    expect(span({ col: 3, row: 1 }, { col: 5, row: 1 }, 0)).toEqual({
      column: 0,
      row: 0,
      length: 1,
    })
  })
})
