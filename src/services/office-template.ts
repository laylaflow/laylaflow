/**
 * Virtual Office templates — export a proven multi-agent office (workflow
 * definition + referenced AI employee roles + departments) into a shareable,
 * reinstallable bundle (blueprint killer feature #3: agencies clone an office
 * into a new client workspace in seconds).
 *
 * Install always creates a DRAFT workflow and never auto-publishes or runs
 * anything: the importing owner reviews it first. Roles and departments are
 * matched by name (idempotent) so repeated installs do not duplicate staff.
 */

import crypto from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { validateOfficeWorkflowDefinition, type OfficeDefinition } from '@/services/virtual-office-runtime'
import { DEFAULT_SYSTEM_PROMPT_TEMPLATE } from '@/services/office-agent-roles'

export class OfficeTemplateError extends Error {
  constructor(readonly code: 'NOT_FOUND' | 'INVALID_PAYLOAD' | 'PERSISTENCE_FAILED' | 'TOO_LARGE', message: string) {
    super(message)
    this.name = 'OfficeTemplateError'
  }
}

const TEMPLATE_SELECT = 'id, org_id, name, description, payload, share_token, created_by, created_at, updated_at'
const MAX_ROLES = 20
const MAX_DEPARTMENTS = 12

export interface OfficeTemplatePayload {
  workflow: { name: string; description: string; definition: OfficeDefinition }
  roles: Array<{
    name: string
    roleType: string
    systemPromptTemplate: string
    knowledgeBaseIds: string[]
    toolPermissions: Record<string, string>
    escalationRules: Record<string, unknown>
    departmentName: string | null
    managerName: string | null
    preferredModel: string | null
    preferredProvider: string | null
    usePreferredModel: boolean
  }>
  departments: Array<{ name: string; color: string; sortOrder: number }>
}

export interface OfficeTemplate {
  id: string
  orgId: string
  name: string
  description: string
  shareToken: string
  createdBy: string | null
  createdAt: string
  payload: OfficeTemplatePayload
}

const AI_NODE_TYPES = ['ai_agent', 'ai_assistant', 'classifier']

/**
 * Bundle an office workflow + its referenced roles/departments into a template
 * row with a share token. The definition is validated before export so a
 * template can never carry a broken graph.
 */
export async function exportOfficeTemplate(params: {
  orgId: string
  userId: string
  workflowId: string
  name?: string
  description?: string
}): Promise<OfficeTemplate> {
  const { data: workflow, error: workflowError } = await supabaseAdmin.from('virtual_office_workflows')
    .select('id,org_id,name,description,definition,version,status')
    .eq('id', params.workflowId).eq('org_id', params.orgId).maybeSingle()
  if (workflowError) throw new OfficeTemplateError('PERSISTENCE_FAILED', 'Could not load the office workflow')
  if (!workflow) throw new OfficeTemplateError('NOT_FOUND', 'Office workflow not found')

  const definition = workflow.definition as OfficeDefinition
  const validation = validateOfficeWorkflowDefinition(definition)
  if (!validation.isValid) throw new OfficeTemplateError('INVALID_PAYLOAD', validation.errors.join(' '))

  const nodes = definition.nodes || []
  const roleIds = [...new Set(nodes
    .filter(node => AI_NODE_TYPES.includes(node.type))
    .map(node => typeof (node.config as Record<string, unknown> | undefined)?.roleId === 'string'
      ? String((node.config as Record<string, unknown>).roleId).trim()
      : '')
    .filter(Boolean))]

  const roleRows: OfficeTemplatePayload['roles'] = []
  const departmentIds = new Set<string>()
  if (roleIds.length > 0) {
    const { data: roles, error: rolesError } = await supabaseAdmin
      .from(TABLES.office_agent_roles)
      .select('id, name, role_type, system_prompt_template, knowledge_base_ids, tool_permissions, escalation_rules, department_id, manager_role_id, preferred_model, preferred_provider, use_preferred_model')
      .eq('org_id', params.orgId).in('id', roleIds)
    if (rolesError) throw new OfficeTemplateError('PERSISTENCE_FAILED', 'Could not load the referenced Office Agent roles')
    if ((roles || []).length < roleIds.length) {
      throw new OfficeTemplateError('INVALID_PAYLOAD', 'One or more Office Agent roles referenced by this workflow no longer exist')
    }
    const byId = new Map((roles || []).map(role => [String(role.id), role as Record<string, unknown>] as const))
    for (const roleId of roleIds) {
      const role = byId.get(roleId)
      if (!role) continue
      if (role.department_id) departmentIds.add(String(role.department_id))
    }
    // Department names resolve before role rows are built.
    const departmentNameById = new Map<string, string>()
    if (departmentIds.size > 0) {
      const { data: departments } = await supabaseAdmin.from('virtual_office_departments')
        .select('id,name').eq('org_id', params.orgId).in('id', [...departmentIds]).eq('status', 'active')
      for (const row of departments || []) departmentNameById.set(String(row.id), String(row.name))
    }
    for (const roleId of roleIds) {
      const role = byId.get(roleId)
      if (!role) continue
      const manager = role.manager_role_id ? byId.get(String(role.manager_role_id)) : null
      roleRows.push({
        name: String(role.name),
        roleType: String(role.role_type || 'custom'),
        systemPromptTemplate: String(role.system_prompt_template || DEFAULT_SYSTEM_PROMPT_TEMPLATE),
        knowledgeBaseIds: Array.isArray(role.knowledge_base_ids) ? role.knowledge_base_ids.map(String) : [],
        toolPermissions: (role.tool_permissions as Record<string, string>) || {},
        escalationRules: (role.escalation_rules as Record<string, unknown>) || {},
        departmentName: role.department_id ? departmentNameById.get(String(role.department_id)) || null : null,
        managerName: manager ? String(manager.name) : null,
        preferredModel: role.preferred_model ? String(role.preferred_model) : null,
        preferredProvider: role.preferred_provider ? String(role.preferred_provider) : null,
        usePreferredModel: role.use_preferred_model === true,
      })
    }
  }

  const departmentRows: OfficeTemplatePayload['departments'] = []
  if (departmentIds.size > 0) {
    const { data: departments, error: departmentsError } = await supabaseAdmin.from('virtual_office_departments')
      .select('name,color,sort_order').eq('org_id', params.orgId).in('id', [...departmentIds]).eq('status', 'active')
    if (departmentsError) throw new OfficeTemplateError('PERSISTENCE_FAILED', 'Could not load the referenced departments')
    for (const row of departments || []) {
      departmentRows.push({ name: String(row.name), color: String(row.color || '#64748b'), sortOrder: Number(row.sort_order || 0) })
    }
    if (departmentRows.length > MAX_DEPARTMENTS) departmentRows.length = MAX_DEPARTMENTS
  }
  if (roleRows.length > MAX_ROLES) roleRows.length = MAX_ROLES

  const payload: OfficeTemplatePayload = {
    workflow: {
      name: (params.name || String(workflow.name)).trim().slice(0, 120),
      description: (params.description || String(workflow.description || '')).trim().slice(0, 1000),
      definition,
    },
    roles: roleRows,
    departments: departmentRows,
  }
  const serialized = JSON.stringify(payload)
  if (Buffer.byteLength(serialized, 'utf8') > 262144) {
    throw new OfficeTemplateError('TOO_LARGE', 'The office template exceeds the 256 KiB bundle limit')
  }

  const id = `oftpl-${crypto.randomUUID()}`
  const shareToken = crypto.randomBytes(16).toString('hex')
  const { data: inserted, error: insertError } = await supabaseAdmin.from('virtual_office_templates')
    .insert({
      id, org_id: params.orgId, name: payload.workflow.name, description: payload.workflow.description,
      payload, share_token: shareToken, created_by: params.userId,
    })
    .select(TEMPLATE_SELECT)
    .single()
  if (insertError || !inserted) {
    logger.error({ error: insertError, orgId: params.orgId, workflowId: params.workflowId }, 'Office template export failed')
    throw new OfficeTemplateError('PERSISTENCE_FAILED', 'Could not save the office template')
  }
  return rowToTemplate(inserted as Record<string, unknown>)
}

export async function listOfficeTemplates(orgId: string): Promise<OfficeTemplate[]> {
  const { data, error } = await supabaseAdmin.from('virtual_office_templates')
    .select(TEMPLATE_SELECT)
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
    .limit(100)
  if (error) throw new OfficeTemplateError('PERSISTENCE_FAILED', 'Could not load office templates')
  return (data || []).map(rowToTemplate)
}

export async function getOfficeTemplateByToken(orgId: string, token: string): Promise<OfficeTemplate | null> {
  const { data, error } = await supabaseAdmin.from('virtual_office_templates')
    .select(TEMPLATE_SELECT)
    .eq('org_id', orgId).eq('share_token', token)
    .maybeSingle()
  if (error) throw new OfficeTemplateError('PERSISTENCE_FAILED', 'Could not load the office template')
  return data ? rowToTemplate(data as Record<string, unknown>) : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Install a template into the org: create departments and roles idempotently
 * by name (managers relink by name after all roles exist), then insert the
 * workflow as a fresh DRAFT with a new id. Returns the new workflow id.
 */
export async function installOfficeTemplate(params: { orgId: string; userId: string; templateId: string }): Promise<{ workflowId: string }> {
  const { data: template, error: templateError } = await supabaseAdmin.from('virtual_office_templates')
    .select(TEMPLATE_SELECT)
    .eq('id', params.templateId).eq('org_id', params.orgId)
    .maybeSingle()
  if (templateError) throw new OfficeTemplateError('PERSISTENCE_FAILED', 'Could not load the office template')
  if (!template) throw new OfficeTemplateError('NOT_FOUND', 'Office template not found')

  const payload = template.payload as OfficeTemplatePayload
  if (!isRecord(payload) || !isRecord(payload.workflow) || !isRecord(payload.workflow.definition)) {
    throw new OfficeTemplateError('INVALID_PAYLOAD', 'The office template payload is invalid')
  }
  const definition = payload.workflow.definition as OfficeDefinition
  const validation = validateOfficeWorkflowDefinition(definition)
  if (!validation.isValid) throw new OfficeTemplateError('INVALID_PAYLOAD', validation.errors.join(' '))

  // 1. Departments, idempotent by active name.
  const departmentIdByName = new Map<string, string>()
  for (const department of (Array.isArray(payload.departments) ? payload.departments : []).slice(0, MAX_DEPARTMENTS)) {
    const name = String(department.name || '').trim()
    if (!name || name.length > 80) continue
    const { data: existing } = await supabaseAdmin.from('virtual_office_departments')
      .select('id').eq('org_id', params.orgId).eq('status', 'active').ilike('name', name).maybeSingle()
    if (existing?.id) {
      departmentIdByName.set(name, String(existing.id))
      continue
    }
    const departmentId = `odep-${crypto.randomUUID()}`
    const { error } = await supabaseAdmin.from('virtual_office_departments').insert({
      id: departmentId, org_id: params.orgId, name,
      color: /^#[0-9a-fA-F]{6}$/.test(String(department.color || '')) ? String(department.color) : '#64748b',
      sort_order: Number.isFinite(Number(department.sortOrder)) ? Number(department.sortOrder) : 0,
      status: 'active', created_by: params.userId,
    })
    if (!error) departmentIdByName.set(name, departmentId)
  }

  // 2. Roles, idempotent by name. Managers are relinked in a second pass.
  const roleIdByName = new Map<string, string>()
  const pendingManagers: Array<{ roleId: string; managerName: string }> = []
  for (const role of (Array.isArray(payload.roles) ? payload.roles : []).slice(0, MAX_ROLES)) {
    const name = String(role.name || '').trim()
    if (!name || name.length > 120) continue
    const { data: existing } = await supabaseAdmin.from(TABLES.office_agent_roles)
      .select('id').eq('org_id', params.orgId).eq('name', name).maybeSingle()
    if (existing?.id) {
      roleIdByName.set(name, String(existing.id))
      continue
    }
    const roleId = `oar-${crypto.randomUUID()}`
    const { error } = await supabaseAdmin.from(TABLES.office_agent_roles).insert({
      id: roleId, org_id: params.orgId, name,
      role_type: String(role.roleType || 'custom').slice(0, 60),
      avatar: '',
      system_prompt_template: String(role.systemPromptTemplate || DEFAULT_SYSTEM_PROMPT_TEMPLATE).slice(0, 10000),
      knowledge_base_ids: [], // Knowledge bases are org-local content; templates never copy them.
      tool_permissions: isRecord(role.toolPermissions) ? role.toolPermissions : {},
      escalation_rules: isRecord(role.escalationRules) ? role.escalationRules : {},
      department_id: role.departmentName ? departmentIdByName.get(String(role.departmentName)) || null : null,
      manager_role_id: null,
      preferred_model: role.usePreferredModel && role.preferredModel ? String(role.preferredModel).slice(0, 120) : null,
      preferred_provider: role.preferredProvider === 'openai' || role.preferredProvider === 'anthropic' ? role.preferredProvider : null,
      use_preferred_model: role.usePreferredModel === true,
      status: 'active', created_by: params.userId,
    })
    if (error) {
      logger.warn({ error, orgId: params.orgId, name }, 'Office template role install failed; skipping role')
      continue
    }
    roleIdByName.set(name, roleId)
    if (role.managerName) pendingManagers.push({ roleId, managerName: String(role.managerName) })
  }
  for (const pending of pendingManagers) {
    const managerId = roleIdByName.get(pending.managerName)
    if (!managerId || managerId === pending.roleId) continue
    await supabaseAdmin.from(TABLES.office_agent_roles)
      .update({ manager_role_id: managerId })
      .eq('id', pending.roleId).eq('org_id', params.orgId)
  }

  // 3. The workflow itself, always as a fresh DRAFT with a new id.
  const workflowId = `owf-${crypto.randomUUID()}`
  const { error: workflowError } = await supabaseAdmin.from('virtual_office_workflows').insert({
    id: workflowId, org_id: params.orgId,
    name: `${String(payload.workflow.name || 'Office template').slice(0, 100)}`,
    description: String(payload.workflow.description || '').slice(0, 2000),
    definition, version: 1, status: 'draft', created_by: params.userId,
  })
  if (workflowError) {
    logger.error({ error: workflowError, orgId: params.orgId }, 'Office template workflow install failed')
    throw new OfficeTemplateError('PERSISTENCE_FAILED', 'Could not install the office workflow')
  }
  return { workflowId }
}

function rowToTemplate(row: Record<string, unknown>): OfficeTemplate {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    name: String(row.name),
    description: String(row.description || ''),
    shareToken: String(row.share_token),
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: String(row.created_at),
    payload: row.payload as OfficeTemplatePayload,
  }
}
