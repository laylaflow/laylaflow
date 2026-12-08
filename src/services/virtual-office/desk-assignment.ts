// ===== Virtual Office — desk assignment, hiring, arrangement & controls =====
//
// Seating AI Employees at the pre-built desks, unseating them (the desk
// stays on the floor as an OPEN_SEAT), arranging desks with drag-and-drop
// (persisted coordinates + room/department moves), adding extra desks,
// hiring/offboarding AI Employees, managing departments, and the office
// controls (pause, max runs per workflow).

import { DEFAULT_DESK_MODEL, deskModelProvider } from './desk-model-options'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import type { AddDeskInput, AIEmployee, HireAgentInput, OfficeAutonomyTier, OfficeDepartment, OfficeDesk, OfficeRoom } from '@/lib/office-types'
import {
  AGENT_SELECT_FULL,
  DEPARTMENT_SELECT_FULL,
  DESK_SELECT_FULL,
  ROOM_SELECT_FULL,
  mapAIEmployee,
  mapDepartment,
  mapDesk,
  mapRoom,
} from './floor-store'
import { clampDeskToRoom, MAX_DESKS_PER_OFFICE, nextDeskCode } from './floor-layout'

// ─── Typed errors ────────────────────────────────────────

export type OfficeDeskErrorCode = 'not_found' | 'conflict' | 'invalid' | 'forbidden'

export class OfficeDeskError extends Error {
  readonly code: OfficeDeskErrorCode
  constructor(code: OfficeDeskErrorCode, message: string) {
    super(message)
    this.name = 'OfficeDeskError'
    this.code = code
  }
}

async function recordDeskEvent(orgId: string, input: {
  deskId?: string | null
  deskCode?: string
  event: string
  message: string
  actor: string
  payload?: Record<string, unknown>
}): Promise<void> {
  const { error } = await supabaseAdmin.from(TABLES.virtual_office_desk_events).insert({
    org_id: orgId,
    desk_id: input.deskId ?? null,
    desk_code: input.deskCode ?? '',
    event: input.event,
    message: input.message.slice(0, 2000),
    actor: input.actor.slice(0, 160),
    payload: input.payload || {},
  })
  if (error) logger.error({ orgId, event: input.event, error }, 'Failed to record desk event')
}

// ─── Desk reads ──────────────────────────────────────────

export async function listDesks(orgId: string): Promise<OfficeDesk[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_desks)
    .select(DESK_SELECT_FULL)
    .eq('org_id', orgId)
    .order('desk_code')
  if (error) throw error
  return (data || []).map(mapDesk)
}

export async function getDesk(orgId: string, deskId: string): Promise<OfficeDesk> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_desks)
    .select(DESK_SELECT_FULL)
    .eq('id', deskId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (error || !data) throw new OfficeDeskError('not_found', 'That desk is not on this floor.')
  return mapDesk(data as Record<string, unknown>)
}

export async function listRooms(orgId: string): Promise<OfficeRoom[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_rooms)
    .select(ROOM_SELECT_FULL)
    .eq('org_id', orgId)
    .order('position')
  if (error) throw error
  return (data || []).map(mapRoom)
}

export async function listDepartments(orgId: string): Promise<OfficeDepartment[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_departments)
    .select(DEPARTMENT_SELECT_FULL)
    .eq('org_id', orgId)
    .order('position')
  if (error) throw error
  return (data || []).map(mapDepartment)
}

// ─── Seat / unseat an AI Employee ────────────────────────

export async function assignAgentToDesk(orgId: string, userId: string, deskId: string, agentId: string): Promise<OfficeDesk> {
  const desk = await getDesk(orgId, deskId)
  if (desk.autonomyTier === 'HUMAN_AUTHORITY') {
    throw new OfficeDeskError('forbidden', 'The executive desk is human authority — it stays with the workspace owner.')
  }
  if (desk.status === 'WORKING' || desk.status === 'WAITING_APPROVAL') {
    throw new OfficeDeskError('conflict', `${desk.deskCode} is mid-run. Wait for the run to finish before changing its seat.`)
  }

  const { data: agentRow } = await supabaseAdmin
    .from(TABLES.virtual_office_agents)
    .select(AGENT_SELECT_FULL)
    .eq('id', agentId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (!agentRow) throw new OfficeDeskError('not_found', 'That AI Employee does not exist in this office.')
  const agent = mapAIEmployee(agentRow as Record<string, unknown>)
  if (agent.status !== 'ACTIVE') throw new OfficeDeskError('conflict', 'That AI Employee is offboarded.')

  // If the employee is seated elsewhere, stand them up first (the old desk
  // returns to an open seat; the physical desk is never removed).
  if (agent.assignedDeskId && agent.assignedDeskId !== desk.id) {
    await supabaseAdmin
      .from(TABLES.virtual_office_desks)
      .update({ assigned_agent_id: null, status: 'OPEN_SEAT' })
      .eq('id', agent.assignedDeskId)
      .eq('org_id', orgId)
  }
  // If another employee sits at the target desk, stand them up too.
  if (desk.assignedAgentId && desk.assignedAgentId !== agent.id) {
    await supabaseAdmin
      .from(TABLES.virtual_office_agents)
      .update({ assigned_desk_id: null })
      .eq('id', desk.assignedAgentId)
      .eq('org_id', orgId)
  }

  const { error: updateError } = await supabaseAdmin
    .from(TABLES.virtual_office_desks)
    .update({ assigned_agent_id: agent.id, status: 'IDLE' })
    .eq('id', desk.id)
    .eq('org_id', orgId)
  if (updateError) throw new OfficeDeskError('conflict', 'Could not seat the AI Employee at this desk.')
  await supabaseAdmin
    .from(TABLES.virtual_office_agents)
    .update({ assigned_desk_id: desk.id })
    .eq('id', agent.id)
    .eq('org_id', orgId)

  await recordDeskEvent(orgId, {
    deskId: desk.id,
    deskCode: desk.deskCode,
    event: 'agent_seated',
    message: `${agent.name} (${agent.roleTitle}) was seated at ${desk.deskCode} — ${desk.roleTitle}.`,
    actor: userId,
    payload: { agentId: agent.id, agentName: agent.name },
  })

  return { ...desk, assignedAgentId: agent.id, status: 'IDLE' }
}

export async function unseatDesk(orgId: string, userId: string, deskId: string): Promise<OfficeDesk> {
  const desk = await getDesk(orgId, deskId)
  if (desk.autonomyTier === 'HUMAN_AUTHORITY') {
    throw new OfficeDeskError('forbidden', 'The executive desk stays with the workspace owner.')
  }
  if (!desk.assignedAgentId) {
    throw new OfficeDeskError('conflict', `${desk.deskCode} is already an open seat.`)
  }
  if (desk.status === 'WORKING' || desk.status === 'WAITING_APPROVAL') {
    throw new OfficeDeskError('conflict', `${desk.deskCode} is mid-run. Wait for the run to finish before unseating.`)
  }
  await supabaseAdmin
    .from(TABLES.virtual_office_agents)
    .update({ assigned_desk_id: null })
    .eq('id', desk.assignedAgentId)
    .eq('org_id', orgId)
  await supabaseAdmin
    .from(TABLES.virtual_office_desks)
    .update({ assigned_agent_id: null, status: 'OPEN_SEAT' })
    .eq('id', desk.id)
    .eq('org_id', orgId)

  await recordDeskEvent(orgId, {
    deskId: desk.id,
    deskCode: desk.deskCode,
    event: 'agent_unseated',
    message: `${desk.deskCode} (${desk.roleTitle}) returned to an open seat. The desk remains on the floor.`,
    actor: userId,
  })

  return { ...desk, assignedAgentId: null, status: 'OPEN_SEAT' }
}

// ─── Arrange desks (drag-and-drop persistence) ───────────

export interface MoveDeskInput {
  posX: number
  posY: number
  roomId?: string
}

export async function moveDesk(orgId: string, userId: string, deskId: string, input: MoveDeskInput): Promise<OfficeDesk> {
  const desk = await getDesk(orgId, deskId)
  const rooms = await listRooms(orgId)

  const targetRoomId = input.roomId || desk.roomId
  const targetRoom = rooms.find(room => room.id === targetRoomId)
  if (!targetRoom) throw new OfficeDeskError('invalid', 'The target room does not exist on this floor.')

  // Never let a desk land inside the hallway or outside every room.
  const clamped = clampDeskToRoom(Math.round(input.posX), Math.round(input.posY), targetRoom.bounds)

  const roomChanged = targetRoom.id !== desk.roomId
  const patch: Record<string, unknown> = { pos_x: clamped.posX, pos_y: clamped.posY }
  if (roomChanged) {
    // A desk follows its room's department when it moves across rooms.
    patch.room_id = targetRoom.id
    patch.department_id = targetRoom.departmentId
  }

  const { error } = await supabaseAdmin
    .from(TABLES.virtual_office_desks)
    .update(patch)
    .eq('id', desk.id)
    .eq('org_id', orgId)
  if (error) throw new OfficeDeskError('conflict', 'Could not move that desk.')

  await recordDeskEvent(orgId, {
    deskId: desk.id,
    deskCode: desk.deskCode,
    event: 'desk_moved',
    message: roomChanged
      ? `${desk.deskCode} (${desk.roleTitle}) moved to ${targetRoom.name}.`
      : `${desk.deskCode} (${desk.roleTitle}) repositioned inside ${targetRoom.name}.`,
    actor: userId,
    payload: { posX: clamped.posX, posY: clamped.posY, roomId: targetRoom.id },
  })

  return {
    ...desk,
    posX: clamped.posX,
    posY: clamped.posY,
    roomId: targetRoom.id,
    departmentId: roomChanged ? targetRoom.departmentId : desk.departmentId,
  }
}

// ─── Add an extra desk ───────────────────────────────────

export async function addDesk(orgId: string, userId: string, input: AddDeskInput): Promise<OfficeDesk> {
  const roleTitle = input.roleTitle.trim().slice(0, 160)
  if (!roleTitle) throw new OfficeDeskError('invalid', 'Give the desk a role title.')

  const rooms = await listRooms(orgId)
  const room = rooms.find(candidate => candidate.id === input.roomId)
  if (!room) throw new OfficeDeskError('invalid', 'The target room does not exist on this floor.')

  const desks = await listDesks(orgId)
  if (desks.length >= MAX_DESKS_PER_OFFICE) throw new OfficeDeskError('conflict', `An office can have up to ${MAX_DESKS_PER_OFFICE} desks. Remove one you no longer use before adding another.`)
  const deskCode = nextDeskCode(desks.map(desk => desk.deskCode))

  // Place the desk in the first free slot inside the room (a simple
  // downward stack with a fallback to the room's top-left pad).
  const tier: OfficeAutonomyTier = input.autonomyTier === 'SUPERVISED' ? 'SUPERVISED' : 'AUTO'
  const pad = 12
  const slotWidth = 170
  const slotHeight = 122
  const roomDesks = desks.filter(desk => desk.roomId === room.id)
  let posX = room.bounds.x + pad
  let posY = room.bounds.y + pad
  outer: for (let row = 0; row < 6; row++) {
    for (let col = 0; col < Math.max(1, Math.floor((room.bounds.width - pad * 2) / slotWidth)); col++) {
      const candidateX = room.bounds.x + pad + col * slotWidth
      const candidateY = room.bounds.y + pad + row * slotHeight
      const clamped = clampDeskToRoom(candidateX, candidateY, room.bounds)
      const overlaps = roomDesks.some(desk => Math.abs(desk.posX - clamped.posX) < slotWidth && Math.abs(desk.posY - clamped.posY) < slotHeight)
      if (!overlaps) {
        posX = clamped.posX
        posY = clamped.posY
        break outer
      }
    }
  }

  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_desks)
    .insert({
      org_id: orgId,
      desk_code: deskCode,
      role_slot: input.roleSlot && input.roleSlot.length > 0 ? input.roleSlot : 'RESEARCH_OPS',
      role_title: roleTitle,
      department_id: room.departmentId,
      room_id: room.id,
      pos_x: posX,
      pos_y: posY,
      autonomy_tier: tier,
      status: 'OPEN_SEAT',
    })
    .select(DESK_SELECT_FULL)
    .single()
  if (error || !data) throw new OfficeDeskError('conflict', 'Could not add the desk to the floor.')
  const desk = mapDesk(data as Record<string, unknown>)

  await recordDeskEvent(orgId, {
    deskId: desk.id,
    deskCode: desk.deskCode,
    event: 'desk_added',
    message: `${desk.deskCode} (${desk.roleTitle}) was built into ${room.name}.`,
    actor: userId,
  })

  return desk
}

// ─── Rename / remove a desk ──────────────────────────────

/** The five pre-built desks run the fixed pipeline; only desks added later can be removed. */
const PREBUILT_DESK_CODES: ReadonlySet<string> = new Set(['DESK-01', 'DESK-02', 'DESK-03', 'DESK-04', 'DESK-05'])

export async function renameDesk(orgId: string, userId: string, deskId: string, roleTitle: string): Promise<OfficeDesk> {
  const title = roleTitle.replace(/\s+/g, ' ').trim().slice(0, 160)
  if (!title) throw new OfficeDeskError('invalid', 'Give the desk a role title.')
  const desk = await getDesk(orgId, deskId)
  if (title === desk.roleTitle) return desk
  const { error } = await supabaseAdmin.from(TABLES.virtual_office_desks).update({ role_title: title }).eq('id', desk.id).eq('org_id', orgId)
  if (error) throw new OfficeDeskError('conflict', 'Could not rename the desk.')
  await recordDeskEvent(orgId, {
    deskId: desk.id,
    deskCode: desk.deskCode,
    event: 'desk_renamed',
    message: `${desk.deskCode} renamed from “${desk.roleTitle}” to “${title}”.`,
    actor: userId,
  })
  return { ...desk, roleTitle: title }
}

/**
 * Take an added desk off the floor. Refused for the pre-built five, a desk with someone seated,
 * a desk mid-run, and a desk any workflow step still points at (so no step is left aimed at nothing).
 */
export async function removeDesk(orgId: string, userId: string, deskId: string): Promise<{ deskCode: string }> {
  const desk = await getDesk(orgId, deskId)
  if (PREBUILT_DESK_CODES.has(desk.deskCode) || desk.autonomyTier === 'HUMAN_AUTHORITY') {
    throw new OfficeDeskError('forbidden', `${desk.deskCode} is one of the five pre-built desks the pipeline runs on and cannot be removed.`)
  }
  if (desk.assignedAgentId || desk.assignedHumanId) {
    throw new OfficeDeskError('conflict', `${desk.deskCode} has someone seated. Unseat them first.`)
  }
  if (desk.status === 'WORKING' || desk.status === 'WAITING_APPROVAL') {
    throw new OfficeDeskError('conflict', `${desk.deskCode} is mid-run. Wait for the run to finish.`)
  }
  const { data: nodes, error: nodeError } = await supabaseAdmin
    .from(TABLES.office_workflow_nodes)
    .select('label,desk_code,config')
    .eq('org_id', orgId)
  if (nodeError) throw new OfficeDeskError('conflict', 'Could not check which steps use this desk.')
  const users = ((nodes as Record<string, unknown>[] | null) ?? []).filter(node => {
    const config = (node.config && typeof node.config === 'object' ? node.config : {}) as Record<string, unknown>
    return node.desk_code === desk.deskCode || config.deskId === desk.deskCode || config.targetDeskId === desk.deskCode
  })
  if (users.length > 0) {
    const names = users.slice(0, 3).map(node => `“${String(node.label || 'step')}”`).join(', ')
    throw new OfficeDeskError('conflict', `${desk.deskCode} is used by ${users.length} workflow step${users.length === 1 ? '' : 's'} (${names}). Delete or repoint them first.`)
  }
  const { error } = await supabaseAdmin.from(TABLES.virtual_office_desks).delete().eq('id', desk.id).eq('org_id', orgId)
  if (error) throw new OfficeDeskError('conflict', 'Could not remove the desk.')
  await recordDeskEvent(orgId, {
    deskId: null,
    deskCode: desk.deskCode,
    event: 'desk_removed',
    message: `${desk.deskCode} (${desk.roleTitle}) was removed from the floor.`,
    actor: userId,
  })
  return { deskCode: desk.deskCode }
}

// ─── AI Employees (hire / offboard / list) ───────────────

export async function listAgents(orgId: string): Promise<AIEmployee[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_agents)
    .select(AGENT_SELECT_FULL)
    .eq('org_id', orgId)
    .eq('status', 'ACTIVE')
    .order('created_at')
  if (error) throw error
  return (data || []).map(mapAIEmployee)
}

export async function hireAgent(orgId: string, userId: string, input: HireAgentInput): Promise<AIEmployee> {
  const name = input.name.trim().slice(0, 120)
  const roleTitle = input.roleTitle.trim().slice(0, 160)
  if (!name || !roleTitle) throw new OfficeDeskError('invalid', 'An AI Employee needs a name and a role.')

  const tools = Array.isArray(input.tools)
    ? input.tools
        .filter(tool => tool && typeof tool.name === 'string' && tool.name.trim())
        .slice(0, 30)
        .map(tool => ({ name: tool.name.trim().slice(0, 80), description: String(tool.description || '').slice(0, 300) }))
    : []
  const model = (input.model || DEFAULT_DESK_MODEL).trim().slice(0, 120) || DEFAULT_DESK_MODEL
  if (!deskModelProvider(model)) throw new OfficeDeskError('invalid', 'Choose a supported model (OpenAI GPT, Claude or Gemini) for this employee.')

  // A desk's department follows the desk; the employee inherits it on seating.
  let departmentId: string | null = null
  if (input.deskCode) {
    const desks = await listDesks(orgId)
    const desk = desks.find(candidate => candidate.deskCode === input.deskCode)
    if (!desk) throw new OfficeDeskError('invalid', `No desk ${input.deskCode} on this floor.`)
    if (desk.assignedAgentId) throw new OfficeDeskError('conflict', `${desk.deskCode} already has a seated AI Employee.`)
    if (desk.autonomyTier === 'HUMAN_AUTHORITY') throw new OfficeDeskError('forbidden', 'The executive desk is reserved for the workspace owner.')
    departmentId = desk.departmentId
  }

  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_agents)
    .insert({
      org_id: orgId,
      name,
      role: roleTitle,
      department_id: departmentId,
      model,
      system_prompt: (input.systemPrompt || '').slice(0, 20000),
      tools_json: tools,
      approval_required_tools: Array.isArray(input.approvalRequiredTools)
        ? input.approvalRequiredTools.map(tool => String(tool).slice(0, 80)).filter(tool => tool.length > 0).slice(0, 30)
        : [],
      created_by: userId,
      status: 'ACTIVE',
    })
    .select(AGENT_SELECT_FULL)
    .single()
  if (error || !data) throw new OfficeDeskError('conflict', 'Could not hire that AI Employee (is the name already taken?).')
  const agent = mapAIEmployee(data as Record<string, unknown>)

  if (input.deskCode) {
    const desks = await listDesks(orgId)
    const desk = desks.find(candidate => candidate.deskCode === input.deskCode)!
    await assignAgentToDesk(orgId, userId, desk.id, agent.id)
    return { ...agent, assignedDeskId: desk.id, departmentId: desk.departmentId }
  }
  return agent
}

export async function offboardAgent(orgId: string, userId: string, agentId: string): Promise<void> {
  const { data: agentRow } = await supabaseAdmin
    .from(TABLES.virtual_office_agents)
    .select(AGENT_SELECT_FULL)
    .eq('id', agentId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (!agentRow) throw new OfficeDeskError('not_found', 'That AI Employee does not exist in this office.')
  const agent = mapAIEmployee(agentRow as Record<string, unknown>)
  if (agent.assignedDeskId) {
    await supabaseAdmin
      .from(TABLES.virtual_office_desks)
      .update({ assigned_agent_id: null, status: 'OPEN_SEAT' })
      .eq('id', agent.assignedDeskId)
      .eq('org_id', orgId)
    await recordDeskEvent(orgId, {
      deskId: agent.assignedDeskId,
      event: 'agent_unseated',
      message: `${agent.name} was offboarded; their desk returned to an open seat.`,
      actor: userId,
    })
  }
  await supabaseAdmin
    .from(TABLES.virtual_office_agents)
    .update({ status: 'OFFBOARDED', assigned_desk_id: null })
    .eq('id', agent.id)
    .eq('org_id', orgId)
}

export async function updateAgent(orgId: string, userId: string, agentId: string, patch: { systemPrompt?: string; model?: string; tools?: Array<{ name: string; description: string }> }): Promise<AIEmployee> {
  const update: Record<string, unknown> = {}
  if (typeof patch.systemPrompt === 'string') update.system_prompt = patch.systemPrompt.slice(0, 20000)
  if (typeof patch.model === 'string' && patch.model.trim()) {
    if (!deskModelProvider(patch.model)) throw new OfficeDeskError('invalid', 'Choose a supported model (OpenAI GPT, Claude or Gemini) for this employee.')
    update.model = patch.model.trim().slice(0, 120)
  }
  if (Array.isArray(patch.tools)) {
    update.tools_json = patch.tools
      .filter(tool => tool && typeof tool.name === 'string' && tool.name.trim())
      .slice(0, 30)
      .map(tool => ({ name: tool.name.trim().slice(0, 80), description: String(tool.description || '').slice(0, 300) }))
  }
  if (!Object.keys(update).length) throw new OfficeDeskError('invalid', 'Nothing to update.')
  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_agents)
    .update(update)
    .eq('id', agentId)
    .eq('org_id', orgId)
    .select(AGENT_SELECT_FULL)
    .single()
  if (error || !data) throw new OfficeDeskError('not_found', 'That AI Employee does not exist in this office.')
  void userId
  return mapAIEmployee(data as Record<string, unknown>)
}

// ─── Departments (Manage departments) ────────────────────

export async function createDepartment(orgId: string, userId: string, name: string, color?: string): Promise<OfficeDepartment> {
  const clean = name.trim().slice(0, 120)
  if (!clean) throw new OfficeDeskError('invalid', 'Give the department a name.')
  const safeColor = color && /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#64748b'
  const existing = await listDepartments(orgId)
  const slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'dept'
  const key = `custom-${slug}`
  if (existing.some(department => department.key === key)) {
    throw new OfficeDeskError('conflict', 'A department with that name already exists.')
  }
  const { data, error } = await supabaseAdmin
    .from(TABLES.virtual_office_departments)
    .insert({ org_id: orgId, key, name: clean, color: safeColor, position: existing.length + 1 })
    .select(DEPARTMENT_SELECT_FULL)
    .single()
  if (error || !data) throw new OfficeDeskError('conflict', 'Could not create the department.')
  void userId
  return mapDepartment(data as Record<string, unknown>)
}

// ─── Office controls (pause / cap) ───────────────────────

export interface OfficeControlsPatch {
  paused?: boolean
  maxRunsPerWorkflow?: number
}

export async function updateOfficeControls(orgId: string, userId: string, patch: OfficeControlsPatch): Promise<{ paused: boolean; maxRunsPerWorkflow: number }> {
  const update: Record<string, unknown> = { updated_by: userId }
  if (typeof patch.paused === 'boolean') {
    update.paused = patch.paused
    // A person pausing or resuming takes over from the circuit breaker. Resuming also marks the moment, so the
    // breaker ignores runs that finished before it and does not trip again on the same old failures.
    update.paused_reason = null
    update.paused_by_breaker = false
    update.paused_at = patch.paused ? new Date().toISOString() : null
    if (!patch.paused) update.breaker_cleared_at = new Date().toISOString()
  }
  if (typeof patch.maxRunsPerWorkflow === 'number' && Number.isFinite(patch.maxRunsPerWorkflow)) {
    const cap = Math.round(patch.maxRunsPerWorkflow)
    if (cap < 1 || cap > 10000) throw new OfficeDeskError('invalid', 'Max runs per workflow must be between 1 and 10000.')
    update.max_runs_per_workflow = cap
  }
  const { error } = await supabaseAdmin
    .from(TABLES.virtual_office_state)
    .upsert({ org_id: orgId, ...update }, { onConflict: 'org_id' })
  if (error) throw new OfficeDeskError('conflict', 'Could not save the office controls.')

  const { data: stateRow } = await supabaseAdmin
    .from(TABLES.virtual_office_state)
    .select('paused,max_runs_per_workflow')
    .eq('org_id', orgId)
    .maybeSingle()
  return {
    paused: stateRow?.paused === true,
    maxRunsPerWorkflow: Number(stateRow?.max_runs_per_workflow ?? 50) || 50,
  }
}
