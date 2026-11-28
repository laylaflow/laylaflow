/**
 * Office mini-map — pure layout math.
 *
 * Confirms projectDeskToMiniMap and projectOfficeToMiniMap project desk
 * grid cells correctly into a small mini-map rectangle, sort boxes in
 * visual order, and that shouldShowMiniMap hides the overlay for tiny
 * offices.
 */
import { describe, it, expect } from 'bun:test'
import {
  projectDeskToMiniMap,
  projectOfficeToMiniMap,
  shouldShowMiniMap,
} from '@/lib/office-minimap'
import { OFFICE_GRID_COLUMNS, OFFICE_MAX_ROW } from '@/lib/virtual-office'

function desk(id: string, positionX: number, positionY: number, overrides: Partial<{ memberName: string; workflowStatus: 'active' | 'running' | 'failed' | 'inactive' | 'unassigned'; assignedWorkflowId: string | null }> = {}): { id: string; positionX: number; positionY: number; memberName?: string; workflowStatus?: 'active' | 'running' | 'failed' | 'inactive' | 'unassigned'; assignedWorkflowId?: string | null } {
  return { id, positionX, positionY, ...overrides }
}

describe('office-minimap — pure layout math', () => {
  it('projects a desk in the top-left corner to the padding offset', () => {
    const box = projectDeskToMiniMap(desk('a', 0, 0), { widthPx: 180, heightPx: 120, paddingPx: 4 })
    expect(box.left).toBe(4)
    expect(box.top).toBe(4)
    expect(box.width).toBeCloseTo((180 - 8) / OFFICE_GRID_COLUMNS, 5)
    expect(box.height).toBeCloseTo((120 - 8) / (OFFICE_MAX_ROW + 1), 5)
  })

  it('projects a desk in the bottom-right corner within the mini-map bounds', () => {
    const box = projectDeskToMiniMap(
      desk('a', OFFICE_GRID_COLUMNS - 1, OFFICE_MAX_ROW),
      { widthPx: 180, heightPx: 120, paddingPx: 4 },
    )
    // Should not overflow the mini-map's right or bottom edge.
    expect(box.left + box.width).toBeLessThanOrEqual(180)
    expect(box.top + box.height).toBeLessThanOrEqual(120)
  })

  it('returns the desk id as the box key', () => {
    const box = projectDeskToMiniMap(desk('xyz', 0, 0))
    expect(box.key).toBe('xyz')
  })

  it('falls back to "unassigned" color when workflowStatus is not set', () => {
    const box = projectDeskToMiniMap(desk('a', 0, 0))
    expect(box.color).toBe('unassigned')
  })

  it('passes the workflowStatus through as the color hint', () => {
    const box = projectDeskToMiniMap(desk('a', 0, 0, { workflowStatus: 'running' }))
    expect(box.color).toBe('running')
  })

  it('projects a list of desks in visual order (top-left first)', () => {
    const desks = [
      desk('bottom-right', 11, 50),
      desk('top-left', 0, 0),
      desk('middle', 5, 25),
    ]
    const boxes = projectOfficeToMiniMap(desks)
    expect(boxes.map(b => b.key)).toEqual(['top-left', 'middle', 'bottom-right'])
  })

  it('uses default dimensions when config is omitted', () => {
    const box = projectDeskToMiniMap(desk('a', 0, 0))
    // Default width 180, height 120, padding 4.
    expect(box.left).toBe(4)
    expect(box.top).toBe(4)
  })

  it('shouldShowMiniMap hides the overlay for tiny offices (< 12 desks)', () => {
    expect(shouldShowMiniMap(Array.from({ length: 11 }, (_, i) => desk(`d${i}`, i, 0)))).toBe(false)
  })

  it('shouldShowMiniMap shows the overlay for offices with 12+ desks', () => {
    expect(shouldShowMiniMap(Array.from({ length: 12 }, (_, i) => desk(`d${i}`, i % 12, Math.floor(i / 12))))).toBe(true)
  })

  it('handles an empty desk list without crashing', () => {
    expect(projectOfficeToMiniMap([])).toEqual([])
  })

  it('returns a box whose dimensions are consistent across the whole grid', () => {
    // All cells in the same row should have the same height; all cells in
    // the same column should have the same width.
    const desks = [
      desk('a', 0, 0),
      desk('b', 5, 0),
      desk('c', 0, 10),
    ]
    const boxes = projectOfficeToMiniMap(desks, { widthPx: 240, heightPx: 160, paddingPx: 8 })
    const [a, b, c] = boxes
    expect(a.width).toBe(b.width)
    expect(a.height).toBe(c.height)
  })
})

describe('office-minimap — fits the rows in use', () => {
  it('scales a small office to fill the map height instead of the top 1% of a 100-row grid', () => {
    const boxes = projectOfficeToMiniMap([desk('a', 0, 0), desk('b', 1, 5)], { widthPx: 180, heightPx: 120, paddingPx: 4 })
    const last = boxes[boxes.length - 1]
    expect(last.height).toBeGreaterThan(10)
    expect(last.top + last.height).toBeLessThanOrEqual(120)
  })
  it('honours an explicit row count', () => {
    const box = projectDeskToMiniMap(desk('a', 0, 0), { heightPx: 120, paddingPx: 4, rows: 8 })
    expect(box.height).toBeCloseTo(112 / 8, 5)
  })
})

