/**
 * Pure layout rules for the Virtual Office floor plan. No React, no DOM: the component draws
 * what these functions describe, and tests can check the geometry without a browser.
 */

export const FLOOR_COLUMNS = 12
export const CELL_W = 112
export const CELL_H = 118
/** Space above each cell's furniture, where a room's name sits so it never overlaps a desk. */
export const CELL_HEADER = 22
export const FLOOR_MARGIN = 24
/** The top wall holds the stations (mailroom, studio, integrations, approvals). */
export const WALL_HEIGHT = 104
export const MIN_ROWS = 4
export const MAX_ROWS = 100

export interface PlacedDesk {
  id: string
  positionX: number
  positionY: number
  departmentId?: string | null
}

export interface PlanDepartment {
  id: string
  name: string
  color: string
  status?: string
}

export function cellOrigin(x: number, y: number): { x: number; y: number } {
  return { x: FLOOR_MARGIN + x * CELL_W, y: WALL_HEIGHT + FLOOR_MARGIN + y * CELL_H }
}

export function floorRows(desks: PlacedDesk[]): number {
  const lastRow = desks.reduce((max, desk) => Math.max(max, desk.positionY), -1)
  return Math.min(MAX_ROWS, Math.max(MIN_ROWS, lastRow + 2))
}

/** Columns worth drawing: just past the last used column, never fewer than 8 or more than the grid. */
export function floorColumns(desks: PlacedDesk[]): number {
  const lastColumn = desks.reduce((max, desk) => Math.max(max, desk.positionX), -1)
  return Math.min(FLOOR_COLUMNS, Math.max(8, lastColumn + 2))
}

export function floorSize(rows: number, columns: number = FLOOR_COLUMNS): { width: number; height: number } {
  return { width: FLOOR_MARGIN * 2 + columns * CELL_W, height: WALL_HEIGHT + FLOOR_MARGIN * 2 + rows * CELL_H }
}

export interface Room {
  departmentId: string
  name: string
  color: string
  x: number
  y: number
  width: number
  height: number
  deskCount: number
}

/**
 * A scene's desk grid in its own pixel space: each desk cell is cellWidth × cellHeight,
 * and a desk at grid (0,0) sits at (originX, originY). The top-down plan is the default;
 * the 3D headquarters passes its own metrics so both views share one room rule.
 */
export interface RoomMetrics {
  cellWidth: number
  cellHeight: number
  originX: number
  originY: number
}

/** The top-down floor plan's metrics, used when no scene metrics are given. */
export const PLAN_ROOM_METRICS: RoomMetrics = {
  cellWidth: CELL_W,
  cellHeight: CELL_H,
  originX: FLOOR_MARGIN,
  originY: WALL_HEIGHT + FLOOR_MARGIN,
}

/**
 * One room per department that has at least one visible desk, in the given scene's pixel
 * space. A room is the bounding box of its desks (inflated by `pad`), so people in the same
 * department sit together as soon as they are arranged together. Larger rooms come first
 * so smaller ones draw on top of them.
 */
export function roomBoxes(desks: PlacedDesk[], departments: PlanDepartment[], metrics: RoomMetrics = PLAN_ROOM_METRICS, pad = 5): Room[] {
  const byId = new Map(departments.filter(department => department.status !== 'archived').map(department => [department.id, department]))
  const boxes = new Map<string, { minX: number; maxX: number; minY: number; maxY: number; count: number }>()
  for (const desk of desks) {
    if (!desk.departmentId || !byId.has(desk.departmentId)) continue
    const box = boxes.get(desk.departmentId) ?? { minX: desk.positionX, maxX: desk.positionX, minY: desk.positionY, maxY: desk.positionY, count: 0 }
    box.minX = Math.min(box.minX, desk.positionX)
    box.maxX = Math.max(box.maxX, desk.positionX)
    box.minY = Math.min(box.minY, desk.positionY)
    box.maxY = Math.max(box.maxY, desk.positionY)
    box.count += 1
    boxes.set(desk.departmentId, box)
  }
  return [...boxes.entries()].map(([departmentId, box]) => {
    const department = byId.get(departmentId)!
    return {
      departmentId,
      name: department.name,
      color: /^#[0-9A-Fa-f]{6}$/.test(department.color) ? department.color : '#8b5cf6',
      x: metrics.originX + box.minX * metrics.cellWidth + pad,
      y: metrics.originY + box.minY * metrics.cellHeight + pad,
      width: (box.maxX - box.minX + 1) * metrics.cellWidth - pad * 2,
      height: (box.maxY - box.minY + 1) * metrics.cellHeight - pad * 2,
      deskCount: box.count,
    }
  }).sort((a, b) => b.width * b.height - a.width * a.height)
}

export function computeRooms(desks: PlacedDesk[], departments: PlanDepartment[]): Room[] {
  return roomBoxes(desks, departments)
}

export type DeskState = 'working' | 'online' | 'busy' | 'idle' | 'failed' | 'done'

export function humanDeskState(presence: string): DeskState {
  if (presence === 'online') return 'online'
  if (presence === 'busy') return 'busy'
  return 'idle'
}

export function agentDeskState(status: string): DeskState {
  if (status === 'active') return 'working'
  if (status === 'failed') return 'failed'
  if (status === 'completed') return 'done'
  return 'idle'
}

export const STATE_LABEL: Record<DeskState, string> = {
  working: 'Working', online: 'Online', busy: 'Busy', idle: 'Away', failed: 'Failed', done: 'Finished',
}

export const STATE_COLOR: Record<DeskState, string> = {
  working: '#34d399', online: '#34d399', busy: '#fbbf24', idle: '#64748b', failed: '#fb7185', done: '#60a5fa',
}

export function initials(name: string): string {
  const letters = name.trim().split(/[\s._@-]+/).filter(Boolean).map(part => part[0]).join('')
  return (letters.slice(0, 2) || '?').toUpperCase()
}

export function shorten(text: string, max: number): string {
  const clean = text.trim()
  return clean.length <= max ? clean : `${clean.slice(0, Math.max(1, max - 1))}…`
}

export interface RunSummary { status: string; created_at: string; finished_at?: string | null }

export interface FlowNumbers { running: number; waitingApproval: number; failedToday: number; runsToday: number }

/** Counts for the live strip. `now` is passed in so the result is repeatable in tests. */
export function summarizeRuns(runs: RunSummary[], now: Date): FlowNumbers {
  const dayAgo = now.getTime() - 24 * 3_600_000
  const result: FlowNumbers = { running: 0, waitingApproval: 0, failedToday: 0, runsToday: 0 }
  for (const run of runs) {
    const when = new Date(run.finished_at || run.created_at).getTime()
    if (run.status === 'queued' || run.status === 'running') result.running += 1
    if (run.status === 'waiting_approval') result.waitingApproval += 1
    if (when >= dayAgo) {
      result.runsToday += 1
      if (run.status === 'failed' || run.status === 'outcome_unknown') result.failedToday += 1
    }
  }
  return result
}

export type StationId = 'triggers' | 'approvals' | 'integrations' | 'studio'

export interface LiveRun { id: string; workflow_id: string; status: string; current_node_id: string | null }
export interface LiveWorkflow { id: string; name: string; definition: { nodes: Array<{ id: string; type: string; label: string; config: Record<string, unknown> }> } }
export interface LiveDesk { id: string; userId: string }

export interface DeskWork { runId: string; workflow: string; step: string }
export interface LiveActivity { byDesk: Map<string, DeskWork[]>; byStation: Record<StationId, number> }

const STATION_FOR_NODE: Record<string, StationId> = {
  manual_trigger: 'triggers', schedule_trigger: 'triggers', webhook_trigger: 'triggers', event_trigger: 'triggers',
  approval: 'approvals',
  http_request: 'integrations', email: 'integrations', external_api_response: 'integrations',
}

/**
 * Where is work happening right now? A live run sits on one step. A step that hands work to a
 * person shows up on that person's desk; a step that talks to the outside shows up at its station.
 * Runs whose step or workflow cannot be found are skipped rather than guessed.
 */
export function liveActivity(runs: LiveRun[], workflows: LiveWorkflow[], desks: LiveDesk[]): LiveActivity {
  const workflowById = new Map(workflows.map(workflow => [workflow.id, workflow]))
  const deskByUser = new Map(desks.filter(desk => desk.userId).map(desk => [desk.userId, desk.id]))
  const result: LiveActivity = { byDesk: new Map(), byStation: { triggers: 0, approvals: 0, integrations: 0, studio: 0 } }
  for (const run of runs) {
    if (!['queued', 'running', 'waiting_approval'].includes(run.status) || !run.current_node_id) continue
    const workflow = workflowById.get(run.workflow_id)
    const node = workflow?.definition.nodes.find(item => item.id === run.current_node_id)
    if (!workflow || !node) continue
    if (node.type === 'assignment') {
      const deskId = deskByUser.get(String(node.config.assignedToUserId || ''))
      if (deskId) {
        const list = result.byDesk.get(deskId) ?? []
        list.push({ runId: run.id, workflow: workflow.name, step: node.label })
        result.byDesk.set(deskId, list)
      }
      continue
    }
    const station = STATION_FOR_NODE[node.type]
    if (station) result.byStation[station] += 1
  }
  return result
}

/** Compact token counts for desk plates: 940, 1.2k, 3.4M — never a raw six-digit wall. */
export function formatTokens(total: number): string {
  if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (total >= 1_000) return `${(total / 1_000).toFixed(1).replace(/\.0$/, '')}k`
  return String(Math.max(0, Math.floor(total)))
}

/** The live line under a human desk's nameplate: the step this person is on right now, plus how much else is queued. */
export function deskTaskSummary(tasks: DeskWork[], max = 20): string | null {
  if (!tasks || tasks.length === 0) return null
  const first = shorten(tasks[0].step, max)
  return tasks.length > 1 ? `${first} +${tasks.length - 1}` : first
}

/** The live line under an agent desk's nameplate: delegation while it fans out work, its real spend while it works. */
export function agentDeskTask(status: string, childCount: number, toolCalls: number, totalTokens = 0): string {
  if (status === 'active') return childCount > 0 ? `Delegating · ${childCount} specialists` : `Working · ${toolCalls} calls · ${formatTokens(totalTokens)} tok`
  if (status === 'failed') return toolCalls > 0 ? `Needs attention · ${toolCalls} calls` : 'Needs attention'
  if (status === 'completed') return toolCalls > 0 ? `Completed · ${formatTokens(totalTokens)} tok` : 'Completed'
  return 'Idle'
}
