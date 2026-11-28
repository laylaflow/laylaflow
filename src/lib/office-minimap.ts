/**
 * Office mini-map — pure layout math.
 *
 * Pure helpers that project the office grid into a small mini-map
 * rectangle, used as a zoomed-out overview for large offices (50+ members
 * where the main grid becomes hard to navigate).
 *
 * The Virtual Office is already unique; this commit makes it usable at
 * scale.
 *
 * Strictly additive: a new file. No existing code is modified.
 */

import { OFFICE_GRID_COLUMNS, OFFICE_MAX_ROW } from '@/lib/virtual-office'

/** A minimal desk shape the minimap cares about. Decoupled from the page's
 *  local `Desk` type so we never need to import or modify it. The workflow
 *  status is inferred from the desk's assignedWorkflowId + the store's
 *  workflows + executions inside the minimap component (see
 *  office-minimap.tsx), so callers only pass the structural fields. */
export interface MiniDesk {
  id: string
  /** Grid column (0-based). */
  positionX: number
  /** Grid row (0-based). */
  positionY: number
  /** Optional member name, used for the avatar tint. */
  memberName?: string
  /** Optional workflow assignment; used by the component to infer
   *  workflowStatus. */
  assignedWorkflowId?: string | null
  /** Optional inferred workflow status, used to color the dot. The
   *  minimap component populates this from the store; callers may also
   *  pass it directly to skip the inference. */
  workflowStatus?: 'active' | 'running' | 'failed' | 'inactive' | 'unassigned'
}

export interface MiniMapBox {
  /** Mini-map x in pixels. */
  left: number
  /** Mini-map y in pixels. */
  top: number
  /** Width in pixels. */
  width: number
  /** Height in pixels. */
  height: number
  /** Stable key (the desk id). */
  key: string
  /** Color hint derived from the desk's workflowStatus, used by the
   *  presentation layer to pick a Tailwind class. */
  color: 'active' | 'running' | 'failed' | 'inactive' | 'unassigned'
}

export interface MiniMapConfig {
  /** Mini-map width in pixels. Default 180. */
  widthPx?: number
  /** Mini-map height in pixels. Default 120. */
  heightPx?: number
  /** Padding inside the minimap, in pixels. Default 4. */
  paddingPx?: number
  /** Rows to fit into the height. Default is the full 100-row grid; projectOfficeToMiniMap
   *  fits the rows actually in use so a normal office fills the map instead of its top edge. */
  rows?: number
}

/**
 * Compute the mini-map rectangle for a single desk cell given the
 * mini-map dimensions and the grid bounds.
 *
 * The grid is always 12 columns wide (OFFICE_GRID_COLUMNS) and at most
 * 100 rows tall (OFFICE_MAX_ROW + 1). For tall offices we project the
 * full vertical extent into the mini-map's height, which keeps every
 * desk visible even if the main grid is scrolled.
 */
export function projectDeskToMiniMap(
  desk: MiniDesk,
  config: MiniMapConfig = {},
): MiniMapBox {
  const widthPx = config.widthPx ?? 180
  const heightPx = config.heightPx ?? 120
  const paddingPx = config.paddingPx ?? 4

  // The grid uses all 12 columns but only as many rows as needed (max
  // observed + 1, capped at OFFICE_MAX_ROW + 1). To stay deterministic
  // without the caller having to pass the row count, we always divide by
  // the maximum (100). This makes every office render at the same scale
  // on the mini-map, regardless of how many desks it has.
  const innerWidth = widthPx - paddingPx * 2
  const innerHeight = heightPx - paddingPx * 2
  const cellWidth = innerWidth / OFFICE_GRID_COLUMNS
  const rowCount = Math.max(1, Math.min(OFFICE_MAX_ROW + 1, Math.trunc(config.rows ?? OFFICE_MAX_ROW + 1)))
  const cellHeight = innerHeight / rowCount

  return {
    key: desk.id,
    left: paddingPx + desk.positionX * cellWidth,
    top: paddingPx + desk.positionY * cellHeight,
    width: cellWidth,
    height: cellHeight,
    color: desk.workflowStatus ?? 'unassigned',
  }
}

/**
 * Compute the mini-map rectangles for an entire office, sorted by
 * positionY then positionX so the render order matches the visual grid
 * (top-left → bottom-right). Pure function.
 */
export function projectOfficeToMiniMap(
  desks: readonly MiniDesk[],
  config: MiniMapConfig = {},
): MiniMapBox[] {
  const sorted = [...desks].sort((a, b) =>
    a.positionY === b.positionY
      ? a.positionX - b.positionX
      : a.positionY - b.positionY,
  )
  // Fit the rows in use (at least 4 so a small office is not stretched), unless the caller chose a row count.
  const rows = config.rows ?? Math.max(4, ...sorted.map(desk => desk.positionY + 1))
  return sorted.map(desk => projectDeskToMiniMap(desk, { ...config, rows }))
}

/** Stable color (Tailwind class) for each mini-map dot, based on the
 *  workflow status hint. */
export const MINIMAP_COLORS: Record<MiniMapBox['color'], string> = {
  active: 'bg-emerald-500/80',
  running: 'bg-amber-500/80',
  failed: 'bg-rose-500/80',
  inactive: 'bg-slate-500/60',
  unassigned: 'bg-slate-700/60',
}

/**
 * Decide whether to render the mini-map at all. The mini-map is most
 * useful when the office is large enough that the main grid needs to
 * scroll, so we hide it for tiny offices to keep the floor uncluttered.
 *
 * The threshold is 12 desks (one full row). Below that, the main grid
 * fits on screen anyway.
 */
export function shouldShowMiniMap(desks: readonly MiniDesk[]): boolean {
  return desks.length >= 12
}
