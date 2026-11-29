// ===== Virtual Office — shared types (client + server) =====
// A flat, top-down 2D Architectural Blueprint floor plan with pre-built
// desks. No 3D anywhere: positions are plain blueprint coordinates.

// ─── Enums ───────────────────────────────────────────────

/** How much oversight a desk needs. EXECUTIVE is the human authority desk. */
export type OfficeAutonomyTier = 'AUTO' | 'SUPERVISED' | 'EXECUTIVE'

export const OFFICE_AUTONOMY_TIERS: readonly OfficeAutonomyTier[] = ['AUTO', 'SUPERVISED', 'EXECUTIVE']

/** Desk lifecycle. OPEN_SEAT = built and furnished, but nobody sits there yet. */
export type OfficeDeskStatus = 'OPEN_SEAT' | 'IDLE' | 'WORKING' | 'WAITING_APPROVAL' | 'ERROR'

export const OFFICE_DESK_STATUSES: readonly OfficeDeskStatus[] = ['OPEN_SEAT', 'IDLE', 'WORKING', 'WAITING_APPROVAL', 'ERROR']

/** Office run lifecycle. waiting_approval = paused at the executive desk. */
export type OfficeRunStatus = 'running' | 'waiting_approval' | 'completed' | 'rejected' | 'failed'

/** Pipeline stage a run is at (maps 1:1 onto desk roles). */
export type OfficeRunStage = 'triage' | 'research' | 'draft' | 'approval' | 'dispatch' | 'done'

export const OFFICE_RUN_STAGES: readonly OfficeRunStage[] = ['triage', 'research', 'draft', 'approval', 'dispatch', 'done']

export type OfficeTriggerKind = 'webhook' | 'schedule' | 'event' | 'manual_test'

export type OfficeAgentStatus = 'ACTIVE' | 'OFFBOARDED'

// ─── Blueprint geometry ──────────────────────────────────

export interface OfficeBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface OfficeDoorway {
  side: 'top' | 'bottom' | 'left' | 'right'
  /** Offset of the doorway's centre from the wall's start, in blueprint px. */
  offset: number
  /** Doorway width in blueprint px. */
  width: number
}

// ─── Entities ────────────────────────────────────────────

export interface OfficeDepartment {
  id: string
  key: string
  name: string
  color: string
  position: number
}

export interface OfficeRoom {
  id: string
  key: string
  name: string
  departmentId: string
  bounds: OfficeBounds
  doorways: OfficeDoorway[]
  position: number
}

export interface OfficeDesk {
  id: string
  deskCode: string
  roleTitle: string
  departmentId: string
  roomId: string
  /** Blueprint position of the tile's top-left corner. */
  posX: number
  posY: number
  autonomyTier: OfficeAutonomyTier
  /** Seated AI employee id, or null for an open seat. */
  assignedAgentId: string | null
  /** Seated human id (the executive desk is pre-seated with the owner). */
  assignedHumanId: string | null
  status: OfficeDeskStatus
}

export interface OfficeAgent {
  id: string
  name: string
  role: string
  departmentId: string | null
  model: string
  systemPrompt: string
  /** [{ name, description }] — the tools this employee uses at its desk. */
  tools: Array<{ name: string; description: string }>
  assignedDeskId: string | null
  status: OfficeAgentStatus
  createdAt: string
}

export interface OfficeKnowledgeStation {
  id: string
  key: string
  name: string
  posX: number
  posY: number
  /** Timestamp of the most recent query by a seated agent (drives the pulse). */
  lastQueriedAt: string | null
}

export interface OfficeRun {
  id: string
  workflowId: string | null
  workflowName: string
  triggerKind: OfficeTriggerKind
  subject: string
  status: OfficeRunStatus
  currentStage: OfficeRunStage
  draftSummary: string
  error: string
  startedAt: string
  finishedAt: string | null
}

/** One tool invocation a desk made while working a run stage. */
export interface OfficeToolCall {
  /** Stable tool identifier, e.g. `intake.parse_email` or `email.send_external`. */
  tool: string
  /** What the tool actually did for this run, in one sentence. */
  summary: string
  status: 'ok' | 'error'
}

export interface OfficeDeskEvent {
  id: string
  runId: string | null
  deskId: string | null
  deskCode: string
  event: string
  message: string
  payload: Record<string, unknown>
  /** Structured per-desk tool trail recorded alongside the event (may be empty). */
  toolCalls: OfficeToolCall[]
  actor: string
  createdAt: string
}

export interface OfficeControls {
  paused: boolean
  maxRunsPerWorkflow: number
}

export interface OfficeCounters {
  runningNow: number
  waitingForApproval: number
  failed24h: number
  runs24h: number
  agentsWorking: number
}

/** A pipeline desk whose seat is empty — the floor's guardrail warning. */
export interface OfficeGuardrailWarning {
  deskCode: string
  roleTitle: string
  stage: OfficeRunStage
  message: string
}

export interface OfficeSnapshot {
  canvas: OfficeBounds
  hallway: OfficeBounds
  departments: OfficeDepartment[]
  rooms: OfficeRoom[]
  desks: OfficeDesk[]
  agents: OfficeAgent[]
  knowledgeStations: OfficeKnowledgeStation[]
  runs: OfficeRun[]
  activity: OfficeDeskEvent[]
  controls: OfficeControls
  counters: OfficeCounters
  guardrailWarnings: OfficeGuardrailWarning[]
  /** Set when the desks/rooms tables could not be read (see office-floor degradation). */
  floorIssue: 'table_missing' | 'schema_outdated' | 'unknown' | null
}

// ─── Run pipeline definition (DESK role → stage) ─────────

/** The fixed pipeline: every office run walks these desks in order. */
export interface OfficePipelineStep {
  stage: OfficeRunStage
  deskCode: string
  roleTitle: string
  label: string
  description: string
}

export const OFFICE_PIPELINE: readonly OfficePipelineStep[] = [
  { stage: 'triage', deskCode: 'DESK-01', roleTitle: 'Front Desk Triage', label: 'Step 1 · Triage', description: 'Monitors webhooks and emails, filters spam, classifies intent and urgency.' },
  { stage: 'research', deskCode: 'DESK-02', roleTitle: 'Lead & Ops Researcher', label: 'Step 2 · Research', description: 'Enriches sender and CRM context, queries the Shared Archive.' },
  { stage: 'draft', deskCode: 'DESK-03', roleTitle: 'Content & Draft Specialist', label: 'Step 3 · Draft', description: 'Writes the tailored reply from SOPs. Draft only — never sends.' },
  { stage: 'approval', deskCode: 'DESK-05', roleTitle: 'Executive / Owner Desk', label: 'Step 4 · Executive approval', description: 'Pauses for the owner to approve, edit or reject before anything is sent.' },
  { stage: 'dispatch', deskCode: 'DESK-04', roleTitle: 'Execution & Dispatch', label: 'Step 5 · Dispatch', description: 'Sends the approved email, writes the CRM record, updates billing.' },
] as const

/** Desk codes that must seat an AI employee before a run can start. */
export const OFFICE_REQUIRED_DESK_CODES: readonly string[] = ['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04']

// ─── API payloads ────────────────────────────────────────

export interface HireAgentInput {
  name: string
  role: string
  model?: string
  systemPrompt?: string
  tools?: Array<{ name: string; description: string }>
  /** Seat immediately at this desk (must be an OPEN_SEAT). */
  deskCode?: string
}

export interface AddDeskInput {
  roleTitle: string
  roomId: string
  autonomyTier?: OfficeAutonomyTier
}

export interface DeskMoveInput {
  posX: number
  posY: number
  roomId?: string
}

export type ApprovalDecision = 'approve' | 'edit_approve' | 'reject'

export interface OfficeActivityItem extends OfficeDeskEvent {
  /** Desk the event belongs to, when it is still on the floor. */
  deskRoleTitle?: string
}

/** Degraded-read issue classification for the floor tables. */
export type OfficeFloorIssue = NonNullable<OfficeSnapshot['floorIssue']>

/**
 * Classify a Supabase error against the floor tables so the UI can tell the
 * operator exactly which migration to apply, instead of an empty floor with
 * no explanation.
 */
export function classifyFloorLoadError(error: { code?: string | null; message?: string | null }): OfficeFloorIssue {
  const code = String(error.code || '')
  const message = String(error.message || '')
  if (code === '42P01' || code === 'PGRST205' || /could not find the table/i.test(message)) return 'table_missing'
  if (code === '42703' || code === 'PGRST204' || /column .* does not exist/i.test(message)) return 'schema_outdated'
  return 'unknown'
}

/** Human-readable explanation + fix for each floor issue (banner copy). */
export function floorIssueMessage(issue: OfficeFloorIssue): string {
  if (issue === 'table_missing') {
    return 'The office floor tables are missing in this database. Apply the pending Supabase migrations (supabase/migrations, from 0184_virtual_office_floor.sql), then reload.'
  }
  if (issue === 'schema_outdated') {
    return 'The office floor tables are behind this deployment. Apply migration 0184_virtual_office_floor.sql, then reload.'
  }
  return 'The office floor could not be loaded. Check the API logs and reload.'
}
