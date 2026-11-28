import { describe, expect, it } from 'bun:test'
import {
  cellAfterKey,
  cellFromPoint,
  deskAtCell,
  isDeskMoveKey,
  mapDeskUpdateError,
  parseTrackSizes,
  trackIndexAt,
  type GridGeometry,
} from '@/lib/virtual-office'

// Mirrors the real page: 12 columns, 140px rows, 12px gaps, 16px padding.
const ROW = 140
const GAP = 12
const rows = (count: number) => Array.from({ length: count }, () => ROW)
const geometry = (rowCount: number, columnWidth = 120): GridGeometry => ({
  columnTracks: Array.from({ length: 12 }, () => columnWidth),
  rowTracks: rows(rowCount),
  columnGap: GAP,
  rowGap: GAP,
})
/** Content-box offset of a point `inset` px into row/column `index`. */
const rowStart = (index: number) => index * (ROW + GAP)
const columnStart = (index: number, width = 120) => index * (width + GAP)

describe('parseTrackSizes', () => {
  it('reads resolved pixel tracks', () => {
    expect(parseTrackSizes('120px 131.5px 120px')).toEqual([120, 131.5, 120])
  })

  it('ignores anything that is not a resolved pixel size', () => {
    expect(parseTrackSizes('repeat(12, minmax(120px, 1fr))')).toEqual([])
    expect(parseTrackSizes('none')).toEqual([])
    expect(parseTrackSizes('')).toEqual([])
  })
})

describe('trackIndexAt', () => {
  const tracks = [100, 100, 100]

  it('maps offsets inside tracks', () => {
    expect(trackIndexAt(0, tracks, 10)).toBe(0)
    expect(trackIndexAt(99, tracks, 10)).toBe(0)
    expect(trackIndexAt(120, tracks, 10)).toBe(1)
    expect(trackIndexAt(250, tracks, 10)).toBe(2)
  })

  it('splits each gap down the middle', () => {
    expect(trackIndexAt(104, tracks, 10)).toBe(0)
    expect(trackIndexAt(106, tracks, 10)).toBe(1)
  })

  it('clamps before the first and beyond the last track', () => {
    expect(trackIndexAt(-30, tracks, 10)).toBe(0)
    expect(trackIndexAt(10_000, tracks, 10)).toBe(2)
    expect(trackIndexAt(5, [], 10)).toBe(0)
  })
})

describe('cellFromPoint', () => {
  const g = geometry(12)

  it('finds the cell for a point at the centre of any row', () => {
    for (const row of [0, 1, 5, 9, 11]) {
      expect(cellFromPoint({ x: columnStart(3) + 60, y: rowStart(row) + ROW / 2 }, g)).toEqual({ x: 3, y: row })
    }
  })

  it('keeps the whole of a row, including its lower part, on that row at every depth', () => {
    // The previous maths used floor(y / 150) against rows that are really
    // 152px apart (140 + 12 gap), so the lower part of each cell, plus the
    // padding offset, fell into the next row. Row 0 at 133px into the content
    // (150px from the grid's top edge) resolved to row 1.
    for (const row of [0, 1, 4, 9]) {
      expect(cellFromPoint({ x: 10, y: rowStart(row) + ROW - 1 }, g).y).toBe(row)
      expect(cellFromPoint({ x: 10, y: rowStart(row) + 1 }, g).y).toBe(row)
    }
  })

  it('finds the right column at both edges of the grid, including after the left padding is removed', () => {
    expect(cellFromPoint({ x: 1, y: 10 }, g).x).toBe(0)
    expect(cellFromPoint({ x: columnStart(11) + 119, y: 10 }, g).x).toBe(11)
  })

  it('works for wider columns when the grid stretches', () => {
    const wide = geometry(4, 163.75)
    expect(cellFromPoint({ x: columnStart(7, 163.75) + 80, y: 10 }, wide).x).toBe(7)
  })

  it('clamps points outside the grid', () => {
    expect(cellFromPoint({ x: -50, y: -50 }, g)).toEqual({ x: 0, y: 0 })
    expect(cellFromPoint({ x: 99_999, y: 99_999 }, g)).toEqual({ x: 11, y: 11 })
  })

  it('never returns a row above the supported maximum', () => {
    expect(cellFromPoint({ x: 0, y: 1e9 }, geometry(150)).y).toBe(99)
  })
})

describe('deskAtCell', () => {
  const desks = [
    { id: 'a', positionX: 0, positionY: 0 },
    { id: 'b', positionX: 2, positionY: 1 },
  ]

  it('finds the occupant of a cell', () => {
    expect(deskAtCell(desks, { x: 2, y: 1 })?.id).toBe('b')
    expect(deskAtCell(desks, { x: 5, y: 5 })).toBeUndefined()
  })

  it('ignores the desk being moved, so dropping on its own cell is not a collision', () => {
    expect(deskAtCell(desks, { x: 2, y: 1 }, 'b')).toBeUndefined()
  })
})

describe('cellAfterKey', () => {
  it('moves one cell per arrow press', () => {
    expect(cellAfterKey({ x: 3, y: 2 }, 'ArrowLeft', 5)).toEqual({ x: 2, y: 2 })
    expect(cellAfterKey({ x: 3, y: 2 }, 'ArrowRight', 5)).toEqual({ x: 4, y: 2 })
    expect(cellAfterKey({ x: 3, y: 2 }, 'ArrowUp', 5)).toEqual({ x: 3, y: 1 })
    expect(cellAfterKey({ x: 3, y: 2 }, 'ArrowDown', 5)).toEqual({ x: 3, y: 3 })
  })

  it('stays inside the grid', () => {
    expect(cellAfterKey({ x: 0, y: 0 }, 'ArrowLeft', 5)).toEqual({ x: 0, y: 0 })
    expect(cellAfterKey({ x: 0, y: 0 }, 'ArrowUp', 5)).toEqual({ x: 0, y: 0 })
    expect(cellAfterKey({ x: 11, y: 2 }, 'ArrowRight', 5)).toEqual({ x: 11, y: 2 })
    expect(cellAfterKey({ x: 1, y: 5 }, 'ArrowDown', 5)).toEqual({ x: 1, y: 5 })
  })

  it('recognises only arrow keys', () => {
    expect(isDeskMoveKey('ArrowUp')).toBe(true)
    expect(isDeskMoveKey('Enter')).toBe(false)
    expect(isDeskMoveKey('a')).toBe(false)
  })
})

describe('mapDeskUpdateError', () => {
  it('reports a taken cell differently from a stale revision', () => {
    const taken = mapDeskUpdateError('23505')
    const stale = mapDeskUpdateError('40001')
    expect(taken).toMatchObject({ status: 409, code: 'CELL_OCCUPIED' })
    expect(stale).toMatchObject({ status: 409, code: 'DESK_CHANGED' })
    expect(taken?.error).not.toBe(stale?.error)
    expect(taken?.error.toLowerCase()).toContain('taken')
    expect(stale?.error.toLowerCase()).toContain('another session')
    expect(taken?.error.toLowerCase()).not.toContain('another session')
  })

  it('keeps the other established mappings', () => {
    expect(mapDeskUpdateError('P0002')).toMatchObject({ status: 404, code: 'NOT_FOUND' })
    expect(mapDeskUpdateError('42501')).toMatchObject({ status: 403, code: 'WORKFLOW_FORBIDDEN' })
  })

  it('leaves unknown errors to the caller', () => {
    expect(mapDeskUpdateError('XX000')).toBeNull()
    expect(mapDeskUpdateError(undefined)).toBeNull()
  })
})
