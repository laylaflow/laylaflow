/**
 * Office Agent Roles — specialized sub-agents with a per-tool
 * permission matrix (autonomous / require_approval / forbidden).
 *
 * This is the killer feature from the blueprint: a non-technical
 * founder "hires" a specialized agent (Inbox Triage, Lead Researcher,
 * Content Repurposer), gives it a rulebook (Knowledge Base), and
 * tells it "Don't send anything without showing me first" — via the
 * 3-level permission matrix on every connected tool.
 *
 * Permission levels:
 *   🟢 autonomous       — the agent executes freely (e.g. read emails,
 *                         search KB, create Notion drafts)
 *   🟡 require_approval — the agent stops and asks at the manager's
 *                         desk (e.g. send external email, post to
 *                         LinkedIn, issue a Stripe refund)
 *   🔴 forbidden        — the agent never uses this tool (e.g. delete
 *                         records, issue refunds over $500)
 *
 * The master system prompt template supports {{placeholders}} that
 * the service layer fills at agent-run time:
 *   {{agent_name}}          → the role's name
 *   {{agent_role}}          → the role_type label
 *   {{workspace_name}}      → the org's name
 *   {{injected_kb_context}} → the concatenated KB chunks
 *   {{autonomous_tools_list}} → comma-separated list of autonomous tools
 *   {{approval_tools_list}}   → comma-separated list of approval-required tools
 *   {{forbidden_tools_list}}  → comma-separated list of forbidden tools
 *   {{department_name}}      → the employee's active department
 *   {{manager_name}}         → the employee's active AI manager or office owner
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { z } from 'zod'

const ROLE_SELECT = 'id, org_id, name, role_type, avatar, system_prompt_template, knowledge_base_ids, tool_permissions, escalation_rules, department_id, manager_role_id, preferred_model, preferred_provider, use_preferred_model, status, created_by, created_at, updated_at'

export type ToolPermission = 'autonomous' | 'require_approval' | 'forbidden'

export class OfficeAgentRoleError extends Error {
  constructor(readonly code: 'INVALID_HIERARCHY' | 'ROLE_HAS_REPORTS', message: string) {
    super(message)
    this.name = 'OfficeAgentRoleError'
  }
}

export interface OfficeAgentRole {
  id: string
  orgId: string
  name: string
  roleType: string
  avatar: string
  systemPromptTemplate: string
  knowledgeBaseIds: string[]
  toolPermissions: Record<string, ToolPermission>
  departmentId: string | null
  managerRoleId: string | null
  escalationRules: {
    notifyVia?: string[]
    timeoutHours?: number
    onTimeout?: string
  }
  /** Preferred model for delegated specialist work. Only honored when usePreferredModel is set. */
  preferredModel: string | null
  preferredProvider: 'openai' | 'anthropic' | null
  usePreferredModel: boolean
  status: 'active' | 'disabled'
  createdBy: string | null
  createdAt: string
  updatedAt: string
}

/** Zod schema for the tool_permissions jsonb column. */
export const ToolPermissionsSchema = z.record(
  z.string().min(1).max(100),
  z.enum(['autonomous', 'require_approval', 'forbidden']),
)

/** Zod schema for the escalation_rules jsonb column. */
export const EscalationRulesSchema = z.object({
  notifyVia: z.array(z.string().max(50)).max(5).optional(),
  timeoutHours: z.number().int().min(1).max(168).optional(),
  // auto_approve is not offered: an approval nobody answered must never be approved automatically.
  onTimeout: z.enum(['pause_and_remind', 'auto_fail']).optional(),
}).optional()

/** Zod schema for creating/updating an agent role. */
export const CreateOfficeAgentRoleSchema = z.object({
  name: z.string().min(1).max(120),
  roleType: z.string().min(1).max(60).default('custom'),
  avatar: z.string().max(200).default(''),
  systemPromptTemplate: z.string().max(10_000).default(''),
  knowledgeBaseIds: z.array(z.string().max(200)).max(50).default([]),
  toolPermissions: ToolPermissionsSchema.default({}),
  escalationRules: EscalationRulesSchema.optional(),
  departmentId: z.string().max(200).nullable().optional(),
  managerRoleId: z.string().max(200).nullable().optional(),
  /** Per-specialist model selection: children may run a faster/cheaper model than the manager. */
  preferredModel: z.string().max(120).nullable().optional(),
  preferredProvider: z.enum(['openai', 'anthropic']).nullable().optional(),
  usePreferredModel: z.boolean().default(false),
  status: z.enum(['active', 'disabled']).default('active'),
})

export type CreateOfficeAgentRoleInput = z.infer<typeof CreateOfficeAgentRoleSchema>

/** The default master system prompt template. */
export const DEFAULT_SYSTEM_PROMPT_TEMPLATE = `You are {{agent_name}}, working as the {{agent_role}} inside {{workspace_name}}'s Virtual Office.

### YOUR POSITION IN THE COMPANY
- Department: {{department_name}}
- Reports to: {{manager_name}}

### YOUR KNOWLEDGE BASE & RULES
{{injected_kb_context}}

### YOUR TOOL PERMISSIONS
- AUTONOMOUS (Execute freely): {{autonomous_tools_list}}
- REQUIRES MANAGER STAMP (Stop and ask): {{approval_tools_list}}
- FORBIDDEN (Never use): {{forbidden_tools_list}}

### OPERATING PROTOCOL
1. Complete research, reading, and drafting steps using your AUTONOMOUS tools first.
2. Whenever you need to run a tool marked REQUIRES MANAGER STAMP, do NOT execute it. Instead, output a structured ApprovalRequest containing:
   - Summary: 1 plain-English sentence explaining what you are about to do and why.
   - Draft Payload: The exact email, message, or database change you prepared.
   - Confidence & Risk Note: Flag anything uncertain (e.g., "Customer sounds upset" or "Amount exceeds $100").
3. If an external API fails, report the exact reason in plain English without technical jargon so your manager can fix and resume your desk.`

/**
 * Build the final system prompt by filling the template placeholders
 * with the role's data. Pure function — no database access.
 */
export function buildSystemPrompt(
  template: string,
  params: {
    agentName: string
    agentRole: string
    workspaceName: string
    injectedKbContext: string
    toolPermissions: Record<string, ToolPermission>
    departmentName?: string
    managerName?: string
  },
): string {
  const autonomous = Object.entries(params.toolPermissions)
    .filter(([, perm]) => perm === 'autonomous')
    .map(([tool]) => tool)
    .join(', ')
  const approval = Object.entries(params.toolPermissions)
    .filter(([, perm]) => perm === 'require_approval')
    .map(([tool]) => tool)
    .join(', ')
  const forbidden = Object.entries(params.toolPermissions)
    .filter(([, perm]) => perm === 'forbidden')
    .map(([tool]) => tool)
    .join(', ')
  return template
    .replace(/\{\{agent_name\}\}/g, params.agentName)
    .replace(/\{\{agent_role\}\}/g, params.agentRole)
    .replace(/\{\{workspace_name\}\}/g, params.workspaceName)
    .replace(/\{\{injected_kb_context\}\}/g, params.injectedKbContext)
    .replace(/\{\{autonomous_tools_list\}\}/g, autonomous || '(none)')
    .replace(/\{\{approval_tools_list\}\}/g, approval || '(none)')
    .replace(/\{\{forbidden_tools_list\}\}/g, forbidden || '(none)')
    .replace(/\{\{department_name\}\}/g, params.departmentName?.trim() || 'Unassigned department')
    .replace(/\{\{manager_name\}\}/g, params.managerName?.trim() || 'office owner')
}

/**
 * Check if a tool is allowed for a given role's permission matrix.
 * Returns 'autonomous' (execute freely), 'require_approval' (stop and
 * ask), or 'forbidden' (never use). A tool not in the matrix defaults
 * to 'require_approval' (safest default — ask before doing).
 */
export function checkToolPermission(
  role: Pick<OfficeAgentRole, 'toolPermissions'>,
  toolKey: string,
): ToolPermission {
  return role.toolPermissions[toolKey] ?? 'require_approval'
}

/**
 * Office capability permission keys for read tools, by integration id.
 * Keep in sync with SAFE_AGENT_READ_OPERATIONS in agent-tool-broker.ts
 * (kept inline here so this leaf module stays free of broker imports).
 */
const OFFICE_READ_CAPABILITY_KEYS: Readonly<Record<string, string>> = {
  airtable: 'airtable.read',
  stripe: 'stripe.read',
  google_sheets: 'google_sheets.read',
  gmail: 'gmail.read',
  notion: 'notion.read',
  github: 'github.read',
}

/**
 * Decide whether an office role's permission matrix grants a concrete tool
 * to a specialist. The matrix historically stores human capability keys
 * ("gmail.read", seeded by the starter office packs) while broker tools are
 * named "read_{integrationId}_{operation}_{credentialHash}". Both vocabularies
 * must match or specialists silently receive zero lent tools.
 *
 * Matches, in order:
 *   1. exact tool name           — role.toolPermissions[tool.name]
 *   2. integration capability key — "gmail.read" derived from the tool name
 */
export function officeToolPermissionMatches(
  toolName: string,
  permissions: Record<string, ToolPermission>,
): boolean {
  if (permissions[toolName] === 'autonomous') return true
  // Broker read tools are named read_{integrationId}_{operationKey}_{hash}.
  // Match the longest known integration id first (google_sheets before github).
  const candidates = Object.keys(OFFICE_READ_CAPABILITY_KEYS).sort((a, b) => b.length - a.length)
  for (const integrationId of candidates) {
    if (toolName.startsWith(`read_${integrationId}_`)) {
      return permissions[OFFICE_READ_CAPABILITY_KEYS[integrationId]] === 'autonomous'
    }
  }
  return false
}

/**
 * Active direct reports of one office role (the manager). Tenant-scoped and
 * ordered deterministically. Used by the delegation tooling to build the
 * specialist choices a manager agent may hand work to.
 */
export async function listOfficeDirectReports(roleId: string, orgId: string): Promise<OfficeAgentRole[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.office_agent_roles)
    .select(ROLE_SELECT)
    .eq('org_id', orgId)
    .eq('manager_role_id', roleId)
    .eq('status', 'active')
    .order('created_at', { ascending: true })
    .limit(20)
  if (error) {
    logger.error({ error, orgId, roleId }, 'Failed to list office direct reports')
    throw new OfficeAgentRolesUnavailableError()
  }
  return (data || []).map(rowToRole)
}

export class OfficeAgentRolesUnavailableError extends Error {
  readonly code = 'OFFICE_AGENT_ROLES_UNAVAILABLE' as const
  constructor() {
    super('Office employee roles are temporarily unavailable')
    this.name = 'OfficeAgentRolesUnavailableError'
  }
}

/** Strict role lookup for execution paths: never treat a failed query as an empty hierarchy. */
export async function listOfficeAgentRolesStrict(orgId: string): Promise<OfficeAgentRole[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.office_agent_roles)
    .select(ROLE_SELECT)
    .eq('org_id', orgId)
    .eq('status', 'active')
    .order('created_at', { ascending: true })
  if (error) {
    logger.error({ error, orgId }, 'Failed to list office agent roles for execution')
    throw new OfficeAgentRolesUnavailableError()
  }
  return (data || []).map(rowToRole)
}

/** UI list keeps the established empty-state behavior; execution paths use the strict variant. */
export async function listOfficeAgentRoles(orgId: string): Promise<OfficeAgentRole[]> {
  try {
    return await listOfficeAgentRolesStrict(orgId)
  } catch {
    // The strict function already logged the underlying database failure.
    return []
  }
}

/**
 * Get a single agent role by id. Returns null when not found or when
 * the role does not belong to the caller's org.
 */
export async function getOfficeAgentRole(id: string, orgId: string): Promise<OfficeAgentRole | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.office_agent_roles)
    .select(ROLE_SELECT)
    .eq('id', id)
    .eq('org_id', orgId)
    .maybeSingle()
  if (error || !data) return null
  return rowToRole(data as Record<string, unknown>)
}

/**
 * Create a new agent role. Owner/admin only (enforced by the route).
 * Validates the tool_permissions and escalation_rules via zod.
 */
export async function createOfficeAgentRole(params: {
  orgId: string
  userId: string
  input: CreateOfficeAgentRoleInput
}): Promise<OfficeAgentRole | null> {
  const validated = CreateOfficeAgentRoleSchema.safeParse(params.input)
  if (!validated.success) return null
  const data = validated.data
  // Use the default template when none is provided.
  const template = data.systemPromptTemplate || DEFAULT_SYSTEM_PROMPT_TEMPLATE
  const { data: row, error } = await supabaseAdmin
    .from(TABLES.office_agent_roles)
    .insert({
      org_id: params.orgId,
      name: data.name,
      role_type: data.roleType,
      avatar: data.avatar,
      system_prompt_template: template,
      knowledge_base_ids: data.knowledgeBaseIds,
      tool_permissions: data.toolPermissions,
      escalation_rules: data.escalationRules ?? {},
      department_id: data.departmentId ?? null,
      manager_role_id: data.managerRoleId ?? null,
      preferred_model: data.preferredModel ?? null,
      preferred_provider: data.preferredProvider ?? null,
      use_preferred_model: data.usePreferredModel,
      status: data.status,
      created_by: params.userId,
    })
    .select(ROLE_SELECT)
    .single()
  if (error) {
    logger.error({ error, orgId: params.orgId, name: data.name }, 'Failed to create office agent role')
    if (error.code === '23503' || error.code === '23514') {
      const hasActiveReports = String(error.message || '').includes('OFFICE_ROLE_HAS_ACTIVE_REPORTS')
      throw new OfficeAgentRoleError(
        hasActiveReports ? 'ROLE_HAS_REPORTS' : 'INVALID_HIERARCHY',
        hasActiveReports
          ? 'Reassign or disable active direct reports before disabling this manager.'
          : 'Choose an active department and an active manager in this organization. Reporting lines cannot contain cycles.',
      )
    }
    return null
  }
  return rowToRole(row as Record<string, unknown>)
}

/**
 * Update an existing agent role. Owner/admin only. Validates the
 * tool_permissions and escalation_rules via zod.
 */
export async function updateOfficeAgentRole(params: {
  id: string
  orgId: string
  input: Partial<CreateOfficeAgentRoleInput>
}): Promise<OfficeAgentRole | null> {
  const updates: Record<string, unknown> = {}
  const data = params.input
  if (data.name !== undefined) updates.name = data.name
  if (data.roleType !== undefined) updates.role_type = data.roleType
  if (data.avatar !== undefined) updates.avatar = data.avatar
  if (data.systemPromptTemplate !== undefined) updates.system_prompt_template = data.systemPromptTemplate
  if (data.knowledgeBaseIds !== undefined) updates.knowledge_base_ids = data.knowledgeBaseIds
  if (data.toolPermissions !== undefined) {
    const validated = ToolPermissionsSchema.safeParse(data.toolPermissions)
    if (!validated.success) return null
    updates.tool_permissions = validated.data
  }
  if (data.escalationRules !== undefined) updates.escalation_rules = data.escalationRules ?? {}
  if (data.departmentId !== undefined) updates.department_id = data.departmentId
  if (data.managerRoleId !== undefined) updates.manager_role_id = data.managerRoleId
  if (data.preferredModel !== undefined) updates.preferred_model = data.preferredModel
  if (data.preferredProvider !== undefined) updates.preferred_provider = data.preferredProvider
  if (data.usePreferredModel !== undefined) updates.use_preferred_model = data.usePreferredModel
  if (data.status !== undefined) updates.status = data.status
  if (Object.keys(updates).length === 0) return null
  const { data: row, error } = await supabaseAdmin
    .from(TABLES.office_agent_roles)
    .update(updates)
    .eq('id', params.id)
    .eq('org_id', params.orgId)
    .select(ROLE_SELECT)
    .single()
  if (error) {
    logger.error({ error, id: params.id, orgId: params.orgId }, 'Failed to update office agent role')
    if (error.code === '23503' || error.code === '23514') {
      const hasActiveReports = String(error.message || '').includes('OFFICE_ROLE_HAS_ACTIVE_REPORTS')
      throw new OfficeAgentRoleError(
        hasActiveReports ? 'ROLE_HAS_REPORTS' : 'INVALID_HIERARCHY',
        hasActiveReports
          ? 'Reassign or disable active direct reports before disabling this manager.'
          : 'Choose an active department and an active manager in this organization. Reporting lines cannot contain cycles.',
      )
    }
    return null
  }
  return rowToRole(row as Record<string, unknown>)
}

/**
 * Delete an agent role. Owner/admin only.
 */
export async function deleteOfficeAgentRole(id: string, orgId: string): Promise<boolean> {
  const { error } = await supabaseAdmin
    .from(TABLES.office_agent_roles)
    .delete()
    .eq('id', id)
    .eq('org_id', orgId)
  if (error) {
    logger.error({ error, id, orgId }, 'Failed to delete office agent role')
    if (error.code === '23503') {
      throw new OfficeAgentRoleError('ROLE_HAS_REPORTS', 'Reassign this employee’s direct reports before deleting the role.')
    }
    return false
  }
  return true
}

function rowToRole(row: Record<string, unknown>): OfficeAgentRole {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    name: String(row.name),
    roleType: String(row.role_type || 'custom'),
    avatar: String(row.avatar || ''),
    systemPromptTemplate: String(row.system_prompt_template || ''),
    knowledgeBaseIds: Array.isArray(row.knowledge_base_ids) ? row.knowledge_base_ids as string[] : [],
    toolPermissions: (row.tool_permissions as Record<string, ToolPermission>) || {},
    escalationRules: (row.escalation_rules as OfficeAgentRole['escalationRules']) || {},
    departmentId: row.department_id ? String(row.department_id) : null,
    managerRoleId: row.manager_role_id ? String(row.manager_role_id) : null,
    preferredModel: row.preferred_model ? String(row.preferred_model) : null,
    preferredProvider: row.preferred_provider === 'openai' || row.preferred_provider === 'anthropic' ? row.preferred_provider : null,
    usePreferredModel: row.use_preferred_model === true,
    status: String(row.status || 'active') as 'active' | 'disabled',
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}
