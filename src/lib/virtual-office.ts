import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'

/** Columns that exist on `public.virtual_offices` (see migration 0053). */
const VIRTUAL_OFFICE_COLUMNS = 'id, org_id, name'

export interface VirtualOfficeRow {
  id: string
  org_id: string
  name: string
}

/**
 * Return the organization's virtual office, creating it on first use.
 *
 * `ignoreDuplicates` makes the upsert return no row when the office already
 * exists, so the existing row must be read back with a second query. That
 * query may only select columns that exist on the table.
 */
export async function ensureVirtualOffice(client: SupabaseClient, orgId: string): Promise<VirtualOfficeRow> {
  const { data: inserted, error: insertError } = await client
    .from('virtual_offices')
    .upsert({ org_id: orgId, name: 'Virtual Office' }, { onConflict: 'org_id', ignoreDuplicates: true })
    .select(VIRTUAL_OFFICE_COLUMNS)
    .maybeSingle()
  if (insertError) throw insertError
  if (inserted) return inserted as unknown as VirtualOfficeRow

  const { data: existing, error: selectError } = await client
    .from('virtual_offices')
    .select(VIRTUAL_OFFICE_COLUMNS)
    .eq('org_id', orgId)
    .maybeSingle()
  if (selectError) throw selectError
  if (!existing) throw new Error('Unable to initialize virtual office')
  return existing as unknown as VirtualOfficeRow
}

export const VirtualOfficeDeskUpdateSchema = z.object({
  expectedRevision: z.number().int().min(1).max(2_147_483_647),
  positionX: z.number().int().min(0).max(11),
  positionY: z.number().int().min(0).max(99),
  assignedWorkflowId: z.string().min(1).max(200).nullable(),
})

export type VirtualOfficeDeskUpdate = z.infer<typeof VirtualOfficeDeskUpdateSchema>

// ─── Desk grid geometry ─────────────────────────────────────────────

export const OFFICE_GRID_COLUMNS = 12
export const OFFICE_MAX_ROW = 99

export interface GridGeometry {
  /** Resolved pixel size of each column track, as the browser laid them out. */
  columnTracks: readonly number[]
  /** Resolved pixel size of each row track. */
  rowTracks: readonly number[]
  columnGap: number
  rowGap: number
}

export interface OfficeCell {
  x: number
  y: number
}

/** Parse a resolved `grid-template-columns/rows` value such as "120px 120px". */
export function parseTrackSizes(template: string): number[] {
  return template
    .split(/\s+/)
    .map(part => (part.endsWith('px') ? Number.parseFloat(part) : Number.NaN))
    .filter(size => Number.isFinite(size))
}

/**
 * Index of the track under `offset` (px from the start of the first track).
 * The gap between two tracks is split down the middle, so a point in a gap
 * lands on the nearer track. Points before the first or beyond the last track
 * clamp to those tracks.
 */
export function trackIndexAt(offset: number, tracks: readonly number[], gap: number): number {
  if (tracks.length === 0 || offset <= 0) return 0
  let cursor = 0
  for (let index = 0; index < tracks.length; index++) {
    if (offset < cursor + tracks[index] + gap / 2) return index
    cursor += tracks[index] + gap
  }
  return tracks.length - 1
}

/**
 * The grid cell under a point given in pixels from the top-left of the grid's
 * content box (inside its border and padding, with scroll already added).
 * Uses the browser's measured tracks and gaps rather than assuming sizes, so
 * it stays correct at any width, row count or scroll position.
 */
export function cellFromPoint(point: { x: number; y: number }, geometry: GridGeometry): OfficeCell {
  const x = trackIndexAt(point.x, geometry.columnTracks, geometry.columnGap)
  const y = trackIndexAt(point.y, geometry.rowTracks, geometry.rowGap)
  return {
    x: Math.max(0, Math.min(OFFICE_GRID_COLUMNS - 1, x)),
    y: Math.max(0, Math.min(OFFICE_MAX_ROW, y)),
  }
}

/** The desk occupying a cell, ignoring `excludeId` (the desk being moved). */
export function deskAtCell<T extends { id: string; positionX: number; positionY: number }>(
  desks: readonly T[],
  cell: OfficeCell,
  excludeId?: string,
): T | undefined {
  return desks.find(desk => desk.id !== excludeId && desk.positionX === cell.x && desk.positionY === cell.y)
}

export type DeskMoveKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'

export function isDeskMoveKey(key: string): key is DeskMoveKey {
  return key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown'
}

/** The cell one step away in an arrow-key direction, staying inside the grid. */
export function cellAfterKey(cell: OfficeCell, key: DeskMoveKey, maxRow: number): OfficeCell {
  const lastRow = Math.max(0, Math.min(OFFICE_MAX_ROW, maxRow))
  switch (key) {
    case 'ArrowLeft': return { x: Math.max(0, cell.x - 1), y: cell.y }
    case 'ArrowRight': return { x: Math.min(OFFICE_GRID_COLUMNS - 1, cell.x + 1), y: cell.y }
    case 'ArrowUp': return { x: cell.x, y: Math.max(0, cell.y - 1) }
    case 'ArrowDown': return { x: cell.x, y: Math.min(lastRow, cell.y + 1) }
  }
}

// ─── Desk update errors ─────────────────────────────────────────────

export interface DeskUpdateFailure {
  status: 403 | 404 | 409
  code: 'DESK_CHANGED' | 'CELL_OCCUPIED' | 'NOT_FOUND' | 'WORKFLOW_FORBIDDEN'
  error: string
}

/**
 * Translate a Postgres error code from `update_virtual_office_desk` into the
 * response the client should see. A stale revision and a taken cell are
 * different problems with different fixes, so they must not share a message.
 */
export function mapDeskUpdateError(code: string | undefined): DeskUpdateFailure | null {
  switch (code) {
    case '40001':
      return { status: 409, code: 'DESK_CHANGED', error: 'This desk was changed in another session. The office has been refreshed; try again.' }
    case '23505':
      return { status: 409, code: 'CELL_OCCUPIED', error: 'That spot is already taken by another desk. Choose an empty spot.' }
    case 'P0002':
      return { status: 404, code: 'NOT_FOUND', error: 'Desk or office not found' }
    case '42501':
      return { status: 403, code: 'WORKFLOW_FORBIDDEN', error: 'Assigned workflow is outside this organization' }
    default:
      return null
  }
}
