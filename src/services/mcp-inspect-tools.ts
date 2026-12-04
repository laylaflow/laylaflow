import { z } from 'zod'
import { verifyOrgAccess, safeSingle } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { redactSensitive } from '@/lib/redaction'
import type { WorkflowDefinition } from '@/lib/types'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import { writeAuditLog } from '@/services/audit-log'
import { emptyDraftReviewData, type DraftReviewData } from '@/services/ai/draft-review'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { computeWorkflowPrDiff } from '@/services/workflow-pr-diff'
import { McpToolError, type McpToolContext, type McpToolDefinition } from './mcp-protocol'

/**
 * MCP tools for reading and rolling back saved workflows, so an assistant can change what exists
 * instead of rewriting it blind. Secret-looking values are hidden in what it reads, and
 * `assertNoPlaceholders` stops those hidden values from being saved back by mistake.
 */

export const REDACTED_PLACEHOLDER = '[REDACTED]'

/** Reject a definition that still contains a hidden-secret placeholder from get_workflow. */
export function assertNoPlaceholders(definition: unknown): void {
  const text = JSON.stringify(definition) ?? ''
  if (text.includes(`"${REDACTED_PLACEHOLDER}"`)) {
    throw new McpToolError('The definition contains "[REDACTED]", a value get_workflow hides. Saving it would overwrite a real setting. Reconnect the account in LaylaFlow, or leave that setting out of your change.')
  }
}

function countRedactions(value: unknown, depth = 0): number {
  if (depth > 14) return 0
  if (typeof value === 'string') return value === REDACTED_PLACEHOLDER ? 1 : 0
  if (Array.isArray(value)) return value.reduce<number>((sum, item) => sum + countRedactions(item, depth + 1), 0)
  if (value && typeof value === 'object') return Object.values(value as Record<string, unknown>).reduce<number>((sum, item) => sum + countRedactions(item, depth + 1), 0)
  return 0
}

export interface InspectWorkflowRow {
  id: string; projectId: string; name: string; description: string; isActive: boolean; isValid: boolean
  validationErrors: unknown[]; version: number; definition: unknown; updatedAt: string | null
}
export interface InspectVersionRow { version: number; createdAt: string | null; createdBy: string | null; definition?: unknown }

export interface InspectDeps {
  getRole(userId: string, orgId: string): Promise<string | null>
  loadWorkflow(workflowId: string, orgId: string): Promise<InspectWorkflowRow | null>
  listVersions(workflowId: string, limit: number): Promise<InspectVersionRow[]>
  getVersion(workflowId: string, version: number): Promise<InspectVersionRow | null>
  loadEvidence(projectId: string, orgId: string): Promise<DraftReviewData | null>
  saveRevision(p: { workflowId: string; definition: WorkflowDefinition; version: number; userId: string; isValid: boolean; validationErrors: unknown[] }): Promise<boolean>
  audit(entry: { orgId: string; userId: string; apiTokenId: string; action: string; workflowId: string; metadata?: Record<string, unknown> }): Promise<void>
}

export const defaultInspectDeps: InspectDeps = {
  async getRole(userId, orgId) {
    const { data, error } = await safeSingle<Record<string, unknown>>(
      supabaseAdmin.from(TABLES.organization_members).select('role,status').eq('user_id', userId).eq('org_id', orgId).eq('status', 'active'),
    )
    return error || !data ? null : String(data.role || 'member')
  },
  async loadWorkflow(workflowId, orgId) {
    const row = await verifyOrgAccess(TABLES.workflows, workflowId, orgId)
    if (!row) return null
    return {
      id: String(row.id), projectId: String(row.project_id), name: String(row.name ?? ''), description: String(row.description ?? ''),
      isActive: Boolean(row.is_active), isValid: Boolean(row.is_valid), validationErrors: Array.isArray(row.validation_errors) ? row.validation_errors : [],
      version: typeof row.version === 'number' ? row.version : 0, definition: row.definition, updatedAt: row.updated_at ? String(row.updated_at) : null,
    }
  },
  async listVersions(workflowId, limit) {
    const { data, error } = await supabaseAdmin.from(TABLES.workflow_versions).select('version,created_at,created_by').eq('workflow_id', workflowId).order('version', { ascending: false }).limit(limit)
    if (error) throw new McpToolError('Failed to list versions')
    return (data ?? []).map(r => ({ version: Number(r.version), createdAt: r.created_at ? String(r.created_at) : null, createdBy: r.created_by ? String(r.created_by) : null }))
  },
  async getVersion(workflowId, version) {
    const { data, error } = await supabaseAdmin.from(TABLES.workflow_versions).select('version,created_at,created_by,definition').eq('workflow_id', workflowId).eq('version', version).maybeSingle()
    if (error) throw new McpToolError('Failed to load that version')
    return data ? { version: Number(data.version), createdAt: data.created_at ? String(data.created_at) : null, createdBy: data.created_by ? String(data.created_by) : null, definition: data.definition } : null
  },
  async loadEvidence(projectId, orgId) {
    const [credentials, connectors, workflows] = await Promise.all([
      supabaseAdmin.from(TABLES.credentials).select('id,integration_id,name,auth_type,is_valid').eq('project_id', projectId),
      supabaseAdmin.from(TABLES.custom_connectors).select('id,name,base_url,auth_type,status,operations').eq('org_id', orgId),
      supabaseAdmin.from(TABLES.workflows).select('id,name,is_active,is_valid').eq('project_id', projectId),
    ])
    if (credentials.error || connectors.error || workflows.error) return null
    return { ...emptyDraftReviewData(), credentials: credentials.data ?? [], customConnectors: connectors.data ?? [], workflows: workflows.data ?? [] }
  },
  async saveRevision(p) {
    const { data, error } = await supabaseAdmin.rpc('save_workflow_revision', {
      p_workflow_id: p.workflowId, p_definition: p.definition, p_version: p.version, p_user_id: p.userId, p_actor_user_id: p.userId,
      p_is_active: false, p_is_valid: p.isValid, p_validation_errors: p.validationErrors, p_name: null, p_description: null,
    })
    return !error && Boolean(data)
  },
  async audit(entry) {
    await writeAuditLog({ orgId: entry.orgId, userId: entry.userId, action: entry.action, resourceType: 'workflow', resourceId: entry.workflowId, metadata: { apiTokenId: entry.apiTokenId, ...(entry.metadata ?? {}) } })
  },
}

function parseArgs<T extends z.ZodType>(schema: T, args: Record<string, unknown>): z.infer<T> {
  const parsed = schema.safeParse(args)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new McpToolError(`Invalid ${issue?.path.join('.') || 'arguments'}: ${issue?.message ?? 'invalid value'}`)
  }
  return parsed.data
}

const GetArgs = z.object({ workflowId: z.string().min(1).max(200), version: z.number().int().min(1).max(100000).optional() }).strict()
const ListVersionsArgs = z.object({ workflowId: z.string().min(1).max(200), limit: z.number().int().min(1).max(50).default(20) }).strict()
const DiffArgs = z.object({ workflowId: z.string().min(1).max(200), baseVersion: z.number().int().min(1).max(100000), headVersion: z.number().int().min(1).max(100000) }).strict()
const RollbackArgs = z.object({ workflowId: z.string().min(1).max(200), version: z.number().int().min(1).max(100000) }).strict()

function asDefinition(raw: unknown): WorkflowDefinition | null {
  const parsed = WorkflowDefinitionSchema.safeParse(raw)
  return parsed.success ? parsed.data as WorkflowDefinition : null
}

export function createInspectTools(deps: InspectDeps = defaultInspectDeps): McpToolDefinition[] {
  const getWorkflowTool: McpToolDefinition = {
    name: 'get_workflow',
    title: 'Get a workflow',
    description: 'Read one workflow in full: its settings, state, validation problems and its definition (nodes, edges, variables). Pass version to read an older saved version. Values that look like secrets are replaced with "[REDACTED]". Never save those back: update_workflow refuses a definition that contains them. Read only.',
    inputSchema: {
      type: 'object',
      properties: { workflowId: { type: 'string' }, version: { type: 'integer', minimum: 1, description: 'An older saved version from list_workflow_versions. Defaults to the current one.' } },
      required: ['workflowId'], additionalProperties: false,
    },
    requiredScopes: ['workflows:read'],
    async run(rawArgs, ctx) {
      const args = parseArgs(GetArgs, rawArgs)
      const workflow = await deps.loadWorkflow(args.workflowId, ctx.orgId)
      if (!workflow) throw new McpToolError('Workflow not found')
      let definition: unknown = workflow.definition
      let version = workflow.version
      if (args.version !== undefined && args.version !== workflow.version) {
        const old = await deps.getVersion(workflow.id, args.version)
        if (!old) throw new McpToolError('That version was not found')
        definition = old.definition
        version = old.version
      }
      const safe = redactSensitive(definition)
      return {
        data: {
          id: workflow.id, projectId: workflow.projectId, name: workflow.name, description: workflow.description,
          active: workflow.isActive, valid: workflow.isValid, currentVersion: workflow.version, version,
          validationErrors: workflow.isValid ? [] : workflow.validationErrors, updatedAt: workflow.updatedAt,
          hiddenSecretValues: countRedactions(safe), definition: safe,
          note: workflow.isActive ? 'This workflow is live. An assistant cannot change it until a person switches it off in LaylaFlow.' : 'This workflow is switched off, so update_workflow can change it.',
        },
      }
    },
  }

  const listVersionsTool: McpToolDefinition = {
    name: 'list_workflow_versions',
    title: 'List workflow versions',
    description: 'List the saved versions of a workflow, newest first, with when each was saved. Every update_workflow and rollback_workflow makes a new version. Read only.',
    inputSchema: { type: 'object', properties: { workflowId: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 } }, required: ['workflowId'], additionalProperties: false },
    requiredScopes: ['workflows:read'],
    async run(rawArgs, ctx) {
      const args = parseArgs(ListVersionsArgs, rawArgs)
      const workflow = await deps.loadWorkflow(args.workflowId, ctx.orgId)
      if (!workflow) throw new McpToolError('Workflow not found')
      const versions = await deps.listVersions(workflow.id, args.limit)
      return { data: { workflowId: workflow.id, currentVersion: workflow.version, versions: versions.map(v => ({ version: v.version, savedAt: v.createdAt, savedBy: v.createdBy, current: v.version === workflow.version })) } }
    },
  }

  const diffTool: McpToolDefinition = {
    name: 'diff_workflow_versions',
    title: 'Compare two workflow versions',
    description: 'Show what changed between two saved versions: added, removed and changed steps and connections, new or changed settings (secrets hidden), risk changes such as new steps that write to other apps, and missing accounts. Read only.',
    inputSchema: { type: 'object', properties: { workflowId: { type: 'string' }, baseVersion: { type: 'integer', minimum: 1 }, headVersion: { type: 'integer', minimum: 1 } }, required: ['workflowId', 'baseVersion', 'headVersion'], additionalProperties: false },
    requiredScopes: ['workflows:read'],
    async run(rawArgs, ctx) {
      const args = parseArgs(DiffArgs, rawArgs)
      if (args.baseVersion === args.headVersion) throw new McpToolError('baseVersion and headVersion must be different')
      const workflow = await deps.loadWorkflow(args.workflowId, ctx.orgId)
      if (!workflow) throw new McpToolError('Workflow not found')
      const [base, head] = await Promise.all([deps.getVersion(workflow.id, args.baseVersion), deps.getVersion(workflow.id, args.headVersion)])
      if (!base) throw new McpToolError(`Version ${args.baseVersion} was not found`)
      if (!head) throw new McpToolError(`Version ${args.headVersion} was not found`)
      const baseDef = asDefinition(base.definition)
      const headDef = asDefinition(head.definition)
      if (!baseDef || !headDef) throw new McpToolError('One of those versions has a definition that cannot be compared')
      const evidence = (await deps.loadEvidence(workflow.projectId, ctx.orgId)) ?? emptyDraftReviewData()
      const diff = computeWorkflowPrDiff(baseDef, headDef, { ...evidence, excludeWorkflowId: workflow.id })
      return { data: { workflowId: workflow.id, base: `v${base.version}`, head: `v${head.version}`, diff } }
    },
  }

  const rollbackTool: McpToolDefinition = {
    name: 'rollback_workflow',
    title: 'Restore an older version',
    description: 'Restore the definition of an older version as a new version of a workflow that is switched off. Nothing is deleted: the current version stays in the history. A live workflow cannot be rolled back by an assistant. Check the result with validate_workflow.',
    inputSchema: { type: 'object', properties: { workflowId: { type: 'string' }, version: { type: 'integer', minimum: 1, description: 'The version to restore, from list_workflow_versions.' } }, required: ['workflowId', 'version'], additionalProperties: false },
    requiredScopes: ['workflows:write'],
    async run(rawArgs, ctx) {
      const args = parseArgs(RollbackArgs, rawArgs)
      const role = await deps.getRole(ctx.userId, ctx.orgId)
      if (role !== 'owner' && role !== 'admin') throw new McpToolError('Only an organization owner or admin can change workflows, and this token belongs to someone else')
      const workflow = await deps.loadWorkflow(args.workflowId, ctx.orgId)
      if (!workflow) throw new McpToolError('Workflow not found')
      if (workflow.isActive) throw new McpToolError('This workflow is live. A person must switch it off in LaylaFlow before an assistant can roll it back.')
      if (args.version === workflow.version) throw new McpToolError('That is already the current version')
      const old = await deps.getVersion(workflow.id, args.version)
      if (!old) throw new McpToolError('That version was not found')
      const definition = asDefinition(old.definition)
      if (!definition) throw new McpToolError('That version has a definition that cannot be restored')
      const validation = validateWorkflowDAG(definition)
      const nextVersion = workflow.version + 1
      const saved = await deps.saveRevision({ workflowId: workflow.id, definition, version: nextVersion, userId: ctx.userId, isValid: validation.isValid, validationErrors: validation.errors })
      if (!saved) throw new McpToolError('Failed to restore that version')
      try { await deps.audit({ orgId: ctx.orgId, userId: ctx.userId, apiTokenId: ctx.apiTokenId, action: 'mcp.workflow_rollback', workflowId: workflow.id, metadata: { restoredFromVersion: args.version, revision: nextVersion } }) } catch { /* the restore already happened */ }
      return { data: { workflowId: workflow.id, active: false, version: nextVersion, restoredFromVersion: args.version, valid: validation.isValid, errors: validation.errors, warnings: validation.warnings } }
    },
  }

  return [getWorkflowTool, listVersionsTool, diffTool, rollbackTool]
}

export const LAYLAFLOW_MCP_INSPECT_TOOLS: readonly McpToolDefinition[] = createInspectTools()
