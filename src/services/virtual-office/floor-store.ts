// ===== Virtual Office — floor store (server) =====
//
// Ensures the pre-built blueprint (departments, rooms, desks, archive
// stations) exists for an organization, and loads the whole office snapshot.
//
// The floor read degrades gracefully: if the office tables are missing
// (migration 0184 not applied) the snapshot reports `table_missing`; if a
// column is missing (database behind the deployment) it retries with a
// reduced column list and reports `schema_outdated`. The UI shows the exact
// fix in a banner instead of rendering an empty, unexplained floor.

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import {
  classifyFloorLoadError,
  type AIEmployee,
  type DeskRoleSlot,
  type OfficeControls,
  type OfficeCounters,
  type OfficeDesk,
  type OfficeDeskEvent,
  type OfficeDepartment,
  type OfficeFloorIssue,
  type OfficeGuardrailWarning,
  type OfficeKnowledgeStation,
  type OfficeRoom,
  type OfficeRun,
  type OfficeRunStage,
  type OfficeRunStatus,
  type OfficeToolCall,
  type OfficeTriggerKind,
  type OfficeAutonomyTier,
  type OfficeDeskStatus,
  OFFICE_REQUIRED_DESK_CODES,
} from '@/lib/office-types'
import {
  OFFICE_CANVAS,
  OFFICE_HALLWAY,
  OFFICE_DEPARTMENT_SEEDS,
  OFFICE_ROOM_SEEDS,
  OFFICE_DESK_SEEDS,
  OFFICE_KNOWLEDGE_STATION_SEEDS,
} from './floor-layout'

// ─── Column lists (full vs base for the degraded retry) ──

const DEPARTMENT_SELECT_FULL = 'id,org_id,key,name,color,position'
const ROOM_SELECT_FULL = 'id,org_id,key,name,department_id,pos_x,pos_y,width,height,doorways,position'
const DESK_SELECT_FULL =
  'id,org_id,desk_code,role_slot,role_title,department_id,room_id,pos_x,pos_y,autonomy_tier,assigned_agent_id,assigned_human_id,status'
// assigned_human_id arrived with 0184 too; the base list is the reduced
// projection used when the database answers 42703 (a column it does not know).
const DESK_SELECT_BASE =
  'id,org_id,desk_code,role_title,department_id,room_id,pos_x,pos_y,autonomy_tier,assigned_agent_id,status'
const AGENT_SELECT_FULL = 'id,org_id,name,role,department_id,model,system_prompt,tools_json,approval_required_tools,assigned_desk_id,status,created_at'
const STATION_SELECT_FULL = 'id,org_id,key,name,pos_x,pos_y,last_queried_at'
const RUN_SELECT_FULL = 'id,org_id,workflow_id,workflow_name,trigger_kind,subject,status,current_stage,draft_summary,error,started_at,finished_at'
const EVENT_SELECT_FULL = 'id,org_id,run_id,desk_id,desk_code,event,message,payload,tool_calls,actor,created_at'

// ─── Row → entity mappers ────────────────────────────────

type Row = Record<string, unknown>

function mapDepartment(row: Row): OfficeDepartment {
  return {
    id: String(row.id),
    key: String(row.key),
    name: String(row.name),
    color: String(row.color || '#64748b'),
    position: Number(row.position ?? 0),
  }
}

function mapRoom(row: Row): OfficeRoom {
  let doorways: OfficeRoom['doorways'] = []
  const raw = row.doorways
  if (Array.isArray(raw)) {
    doorways = raw
      .filter((d): d is Row => Boolean(d) && typeof d === 'object')
      .map(d => ({
        side: (['top', 'bottom', 'left', 'right'] as const).includes(d.side as 'top')
          ? (d.side as 'top' | 'bottom' | 'left' | 'right')
          : 'bottom',
        offset: Number(d.offset ?? 0),
        width: Number(d.width ?? 90),
      }))
  }
  return {
    id: String(row.id),
    key: String(row.key),
    name: String(row.name),
    departmentId: String(row.department_id),
    bounds: {
      x: Number(row.pos_x ?? 0),
      y: Number(row.pos_y ?? 0),
      width: Number(row.width ?? 200),
      height: Number(row.height ?? 140),
    },
    doorways,
    position: Number(row.position ?? 0),
  }
}

function mapDesk(row: Row): OfficeDesk {
  const roleSlots: readonly DeskRoleSlot[] = ['FRONT_DESK_TRIAGE', 'RESEARCH_OPS', 'CONTENT_DRAFT', 'EXECUTION_DISPATCH', 'EXECUTIVE_APPROVAL']
  return {
    id: String(row.id),
    deskCode: String(row.desk_code),
    roleSlot: roleSlots.includes(row.role_slot as DeskRoleSlot) ? (row.role_slot as DeskRoleSlot) : 'RESEARCH_OPS',
    roleTitle: String(row.role_title),
    departmentId: String(row.department_id),
    roomId: String(row.room_id),
    posX: Number(row.pos_x ?? 0),
    posY: Number(row.pos_y ?? 0),
    autonomyTier: (['AUTO', 'SUPERVISED', 'HUMAN_AUTHORITY'] as const).includes(row.autonomy_tier as 'AUTO')
      ? (row.autonomy_tier as OfficeAutonomyTier)
      : 'AUTO',
    assignedAgentId: row.assigned_agent_id ? String(row.assigned_agent_id) : null,
    assignedHumanId: row.assigned_human_id ? String(row.assigned_human_id) : null,
    status: (['OPEN_SEAT', 'IDLE', 'WORKING', 'WAITING_APPROVAL', 'ERROR'] as const).includes(row.status as 'OPEN_SEAT')
      ? (row.status as OfficeDeskStatus)
      : 'OPEN_SEAT',
  }
}

function mapAIEmployee(row: Row): AIEmployee {
  let tools: AIEmployee['tools'] = []
  if (Array.isArray(row.tools_json)) {
    tools = row.tools_json
      .filter((t): t is Row => Boolean(t) && typeof t === 'object')
      .map(t => ({ name: String(t.name ?? 'tool'), description: String(t.description ?? '') }))
  }
  const allowedTools = tools.map(tool => tool.name)
  let approvalRequiredTools: string[] = []
  if (Array.isArray(row.approval_required_tools)) {
    approvalRequiredTools = row.approval_required_tools
      .map(tool => String(tool))
      .filter(tool => tool.length > 0)
  }
  return {
    id: String(row.id),
    name: String(row.name),
    roleTitle: String(row.role),
    departmentId: row.department_id ? String(row.department_id) : null,
    model: String(row.model || ''),
    systemPrompt: String(row.system_prompt || ''),
    allowedTools,
    approvalRequiredTools,
    tools,
    assignedDeskId: row.assigned_desk_id ? String(row.assigned_desk_id) : null,
    status: row.status === 'OFFBOARDED' ? 'OFFBOARDED' : 'ACTIVE',
    createdAt: String(row.created_at ?? ''),
  }
}

function mapRun(row: Row): OfficeRun {
  const stages = ['triage', 'research', 'draft', 'approval', 'dispatch', 'done'] as const
  return {
    id: String(row.id),
    workflowId: row.workflow_id ? String(row.workflow_id) : null,
    workflowName: String(row.workflow_name || ''),
    triggerKind: (['webhook', 'schedule', 'event', 'manual_test'] as const).includes(row.trigger_kind as 'webhook')
      ? (row.trigger_kind as OfficeTriggerKind)
      : 'manual_test',
    subject: String(row.subject || 'Intake request'),
    status: (['queued', 'running', 'waiting_approval', 'completed', 'rejected', 'failed'] as const).includes(row.status as 'running')
      ? (row.status as OfficeRunStatus)
      : 'running',
    currentStage: (stages as readonly string[]).includes(String(row.current_stage))
      ? (String(row.current_stage) as OfficeRunStage)
      : 'triage',
    draftSummary: String(row.draft_summary || ''),
    error: String(row.error || ''),
    startedAt: String(row.started_at ?? ''),
    finishedAt: row.finished_at ? String(row.finished_at) : null,
  }
}

/** Map a raw tool_calls jsonb array into typed tool calls, dropping junk rows. */
function mapToolCalls(raw: unknown): OfficeToolCall[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((entry): entry is Row => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
    .map(entry => ({
      tool: String(entry.tool || ''),
      summary: String(entry.summary || ''),
      status: entry.status === 'error' ? ('error' as const) : ('ok' as const),
    }))
    .filter(call => call.tool.length > 0)
}

function mapEvent(row: Row): OfficeDeskEvent {
  return {
    id: String(row.id),
    runId: row.run_id ? String(row.run_id) : null,
    deskId: row.desk_id ? String(row.desk_id) : null,
    deskCode: String(row.desk_code || ''),
    event: String(row.event),
    message: String(row.message || ''),
    payload: row.payload && typeof row.payload === 'object' ? (row.payload as Row) : {},
    toolCalls: mapToolCalls(row.tool_calls),
    actor: String(row.actor || 'system'),
    createdAt: String(row.created_at ?? ''),
  }
}

// ─── Floor seed (idempotent — the floor is pre-built) ────

export async function ensureOfficeFloor(orgId: string, userId: string): Promise<void> {
  // 1. Departments
  const { data: existingDepartments, error: departmentsError } = await supabaseAdmin
    .from(TABLES.virtual_office_departments)
    .select(DEPARTMENT_SELECT_FULL)
    .eq('org_id', orgId)
  if (departmentsError) throw departmentsError
  const departmentByKey = new Map<string, Row>((existingDepartments || []).map(row => [String(row.key), row as Row]))
  const missingDepartments = OFFICE_DEPARTMENT_SEEDS.filter(seed => !departmentByKey.has(seed.key))
  if (missingDepartments.length) {
    const { data: insertedDepartments, error: insertError } = await supabaseAdmin
      .from(TABLES.virtual_office_departments)
      .insert(missingDepartments.map(seed => ({ org_id: orgId, key: seed.key, name: seed.name, color: seed.color, position: seed.position })))
      .select(DEPARTMENT_SELECT_FULL)
    if (insertError) throw insertError
    for (const row of insertedDepartments || []) departmentByKey.set(String(row.key), row as Row)
  }

  // 2. Rooms
  const { data: existingRooms, error: roomsError } = await supabaseAdmin
    .from(TABLES.virtual_office_rooms)
    .select(ROOM_SELECT_FULL)
    .eq('org_id', orgId)
  if (roomsError) throw roomsError
  const roomByKey = new Map<string, Row>((existingRooms || []).map(row => [String(row.key), row as Row]))
  const missingRooms = OFFICE_ROOM_SEEDS.filter(seed => !roomByKey.has(seed.key))
  if (missingRooms.length) {
    const { data: insertedRooms, error: insertError } = await supabaseAdmin
      .from(TABLES.virtual_office_rooms)
      .insert(missingRooms.map(seed => ({
        org_id: orgId,
        key: seed.key,
        name: seed.name,
        department_id: String(departmentByKey.get(seed.departmentKey)?.id),
        pos_x: seed.bounds.x,
        pos_y: seed.bounds.y,
        width: seed.bounds.width,
        height: seed.bounds.height,
        doorways: seed.doorways,
        position: seed.position,
      })))
      .select(ROOM_SELECT_FULL)
    if (insertError) throw insertError
    for (const row of insertedRooms || []) roomByKey.set(String(row.key), row as Row)
  }

  // 3. Pre-built desks — exist before any AI Employee is hired.
  // The read degrades the same way as readFloor: when the database is behind
  // (42703), retry with the base column list instead of failing the seed.
  let deskRows: { rows: Row[] | null; error: Row | null } = await readDesks(DESK_SELECT_FULL, orgId)
  if (deskRows.error && classifyFloorLoadError(deskRows.error as unknown as Record<string, unknown>) === 'schema_outdated') {
    deskRows = await readDesks(DESK_SELECT_BASE, orgId)
  }
  const desksError = deskRows.error
  if (desksError) throw desksError
  const deskByCode = new Map<string, Row>((deskRows.rows || []).map(row => [String(row.desk_code), row as Row]))
  const missingDesks = OFFICE_DESK_SEEDS.filter(seed => !deskByCode.has(seed.deskCode))
  if (missingDesks.length) {
    const { data: insertedDesks, error: insertError } = await supabaseAdmin
      .from(TABLES.virtual_office_desks)
      .insert(missingDesks.map(seed => {
        const isExecutive = seed.autonomyTier === 'HUMAN_AUTHORITY'
        return {
          org_id: orgId,
          desk_code: seed.deskCode,
          role_slot: seed.roleSlot,
          role_title: seed.roleTitle,
          department_id: String(departmentByKey.get(seed.departmentKey)?.id),
          room_id: String(roomByKey.get(seed.roomKey)?.id),
          pos_x: seed.posX,
          pos_y: seed.posY,
          autonomy_tier: seed.autonomyTier,
          // The executive desk is pre-seated with the workspace owner.
          assigned_human_id: isExecutive ? userId : null,
          status: isExecutive ? 'IDLE' : 'OPEN_SEAT',
        }
      }))
      .select(DESK_SELECT_FULL)
    if (insertError) throw insertError
    for (const row of insertedDesks || []) deskByCode.set(String(row.desk_code), row as Row)
  }

  // 4. Shared Archive knowledge stations
  const { error: stationsError } = await supabaseAdmin
    .from(TABLES.virtual_office_knowledge_stations)
    .upsert(
      OFFICE_KNOWLEDGE_STATION_SEEDS.map(seed => ({
        org_id: orgId,
        key: seed.key,
        name: seed.name,
        pos_x: seed.posX,
        pos_y: seed.posY,
      })),
      { onConflict: 'org_id,key' },
    )
  if (stationsError) throw stationsError

  // 5. Office controls row (defaults)
  const { error: stateError } = await supabaseAdmin
    .from(TABLES.virtual_office_state)
    .upsert({ org_id: orgId }, { onConflict: 'org_id' })
  if (stateError) throw stateError
}

// ─── Degraded floor read ─────────────────────────────────

export interface FloorReadResult {
  desks: OfficeDesk[]
  rooms: OfficeRoom[]
  departments: OfficeDepartment[]
  issue: OfficeFloorIssue | null
}

async function readDesks(select: string, orgId: string): Promise<{ rows: Row[] | null; error: Row | null }> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_desks)
    .select(select)
    .eq('org_id', orgId)
    .order('desk_code')
  return { rows: (data as Row[] | null), error: (error as unknown as Row | null) }
}

/**
 * Read departments + rooms + desks for an org, degrading gracefully when the
 * tables are missing or the schema is behind. When only a column is missing
 * (42703 / PGRST204) the desks read is retried with the base column list and
 * `schema_outdated` is reported; the rest of the office still renders.
 */
export async function readFloor(orgId: string): Promise<FloorReadResult> {
  // Departments and rooms first; a failure there means the whole 0184 floor is absent.
  const { data: departmentRows, error: departmentsError } = await supabaseAdmin
    .from(TABLES.virtual_office_departments)
    .select(DEPARTMENT_SELECT_FULL)
    .eq('org_id', orgId)
    .order('position')
  if (departmentsError) {
    const issue = classifyFloorLoadError(departmentsError as unknown as Record<string, unknown>)
    logger.warn({ orgId, issue, code: (departmentsError as unknown as Record<string, unknown>).code }, 'Office floor read degraded')
    return { desks: [], rooms: [], departments: [], issue }
  }

  const { data: roomRows, error: roomsError } = await supabaseAdmin
    .from(TABLES.virtual_office_rooms)
    .select(ROOM_SELECT_FULL)
    .eq('org_id', orgId)
    .order('position')
  if (roomsError) {
    const issue = classifyFloorLoadError(roomsError as unknown as Record<string, unknown>)
    logger.warn({ orgId, issue, code: (roomsError as unknown as Record<string, unknown>).code }, 'Office floor read degraded')
    return { desks: [], rooms: [], departments: [], issue }
  }

  // Desks: full projection, with a base-column retry when the database is behind.
  let issue: OfficeFloorIssue | null = null
  let deskRows = await readDesks(DESK_SELECT_FULL, orgId)
  if (deskRows.error) {
    const classified = classifyFloorLoadError(deskRows.error as unknown as Record<string, unknown>)
    if (classified === 'schema_outdated') {
      logger.warn({ orgId }, 'Office desks read: database is behind, retrying with base columns (apply migration 0184)');
      const retry = await readDesks(DESK_SELECT_BASE, orgId)
      if (retry.error) {
        return { desks: [], rooms: [], departments: [], issue: classifyFloorLoadError(retry.error) }
      }
      deskRows = retry
      issue = 'schema_outdated'
    } else {
      return { desks: [], rooms: [], departments: [], issue: classified }
    }
  }

  return {
    desks: (deskRows.rows || []).map(mapDesk),
    rooms: (roomRows || []).map(mapRoom),
    departments: (departmentRows || []).map(mapDepartment),
    issue,
  }
}

// ─── Snapshot ────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000

async function countRuns(orgId: string, where: { status?: OfficeRunStatus; since?: string }): Promise<number> {
  let query = supabaseAdmin
    .from(TABLES.virtual_office_runs)
    .select('id', { count: 'exact', head: true })
    .eq('org_id', orgId)
  if (where.status) query = query.eq('status', where.status)
  if (where.since) query = query.gte('started_at', where.since)
  const { count, error } = await query
  if (error) return 0
  return count ?? 0
}

export interface SnapshotOptions {
  /** Include recent runs and activity (default true). */
  withHistory?: boolean
}

export async function loadOfficeSnapshot(orgId: string, userId: string, options: SnapshotOptions = {}): Promise<{
  snapshot: Awaited<ReturnType<typeof buildSnapshotBody>>
  floorIssue: OfficeFloorIssue | null
}> {
  let floor: FloorReadResult
  try {
    await ensureOfficeFloor(orgId, userId)
    floor = await readFloor(orgId)
  } catch (seedError) {
    const issue = classifyFloorLoadError(seedError as unknown as Record<string, unknown>)
    logger.warn({ orgId, issue, err: seedError instanceof Error ? seedError.message : String(seedError) }, 'Office floor ensure failed')
    floor = { desks: [], rooms: [], departments: [], issue }
  }

  const body = await buildSnapshotBody(orgId, floor, options)
  return { snapshot: body, floorIssue: floor.issue }
}

async function buildSnapshotBody(orgId: string, floor: FloorReadResult, options: SnapshotOptions) {
  const withHistory = options.withHistory !== false
  const since = new Date(Date.now() - DAY_MS).toISOString()

  const [agentsResult, stationsResult, runsResult, eventsResult, stateResult, runningCount, waitingCount, failedCount, runs24hCount] = await Promise.all([
    supabaseAdmin.from(TABLES.virtual_office_agents).select(AGENT_SELECT_FULL).eq('org_id', orgId).eq('status', 'ACTIVE').order('created_at'),
    supabaseAdmin.from(TABLES.virtual_office_knowledge_stations).select(STATION_SELECT_FULL).eq('org_id', orgId).order('pos_x'),
    withHistory
      ? supabaseAdmin.from(TABLES.virtual_office_runs).select(RUN_SELECT_FULL).eq('org_id', orgId).order('started_at', { ascending: false }).limit(25)
      : Promise.resolve({ data: [], error: null }),
    withHistory
      ? supabaseAdmin.from(TABLES.virtual_office_desk_events).select(EVENT_SELECT_FULL).eq('org_id', orgId).order('created_at', { ascending: false }).limit(40)
      : Promise.resolve({ data: [], error: null }),
    supabaseAdmin.from(TABLES.virtual_office_state).select('paused,max_runs_per_workflow,paused_reason,paused_by_breaker').eq('org_id', orgId).maybeSingle(),
    countRuns(orgId, { status: 'running' }).then(async running => running + await countRuns(orgId, { status: 'queued' })),
    countRuns(orgId, { status: 'waiting_approval' }),
    countRuns(orgId, { status: 'failed', since }),
    countRuns(orgId, { since }),
  ])

  const agents = (agentsResult.data as Row[] | null || []).map(mapAIEmployee)
  const runs = (runsResult.data as Row[] | null || []).map(mapRun)
  const events = (eventsResult.data as Row[] | null || []).map(mapEvent)
  const stateRow = (stateResult.data as Row | null) || {}

  const controls: OfficeControls = {
    paused: stateRow.paused === true,
    maxRunsPerWorkflow: Number(stateRow.max_runs_per_workflow ?? 50) || 50,
    pausedReason: stateRow.paused === true && typeof stateRow.paused_reason === 'string' ? stateRow.paused_reason : null,
    pausedByBreaker: stateRow.paused === true && stateRow.paused_by_breaker === true,
  }

  const desksByCode = new Map(floor.desks.map(desk => [desk.deskCode, desk]))
  const guardrailWarnings: OfficeGuardrailWarning[] = []
  for (const code of OFFICE_REQUIRED_DESK_CODES) {
    const desk = desksByCode.get(code)
    if (!desk || desk.assignedAgentId) continue
    guardrailWarnings.push({
      deskCode: desk.deskCode,
      roleTitle: desk.roleTitle,
      stage: pipelineStageForDeskCode(code),
      message: `${desk.deskCode} (${desk.roleTitle}) is an open seat. Assign an AI Employee to this desk before runs can pass through it.`,
    })
  }

  const counters: OfficeCounters = {
    runningNow: runningCount,
    waitingForApproval: waitingCount,
    failed24h: failedCount,
    runs24h: runs24hCount,
    agentsWorking: floor.desks.filter(desk => desk.status === 'WORKING').length,
  }

  return {
    canvas: { ...OFFICE_CANVAS },
    hallway: { ...OFFICE_HALLWAY },
    departments: floor.departments,
    rooms: floor.rooms,
    desks: floor.desks,
    agents,
    knowledgeStations: ((stationsResult.data as Row[] | null) || []).map(row => ({
      id: String(row.id),
      key: String(row.key),
      name: String(row.name),
      posX: Number(row.pos_x ?? 0),
      posY: Number(row.pos_y ?? 0),
      lastQueriedAt: row.last_queried_at ? String(row.last_queried_at) : null,
    })) satisfies OfficeKnowledgeStation[],
    runs,
    activity: events,
    controls,
    counters,
    guardrailWarnings,
    floorIssue: floor.issue,
  }
}

function pipelineStageForDeskCode(deskCode: string): OfficeRunStage {
  switch (deskCode) {
    case 'DESK-01': return 'triage'
    case 'DESK-02': return 'research'
    case 'DESK-03': return 'draft'
    case 'DESK-04': return 'dispatch'
    case 'DESK-05': return 'approval'
    default: return 'triage'
  }
}

// ─── Shared internals for the other office services ──────

export {
  mapDesk,
  mapAIEmployee,
  mapRun,
  mapEvent,
  mapDepartment,
  mapRoom,
  DEPARTMENT_SELECT_FULL,
  ROOM_SELECT_FULL,
  DESK_SELECT_FULL,
  DESK_SELECT_BASE,
  AGENT_SELECT_FULL,
  STATION_SELECT_FULL,
  RUN_SELECT_FULL,
  EVENT_SELECT_FULL,
  pipelineStageForDeskCode,
}
