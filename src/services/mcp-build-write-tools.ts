import { z } from 'zod'
import { getOrgProjectIds, safeSingle, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkActiveWorkflowLimit, clearPlanPauseFlag } from '@/lib/plan-limits'
import { CreateWorkflowSchema } from '@/lib/validations'
import type { WorkflowDefinition } from '@/lib/types'
import { writeAuditLog } from '@/services/audit-log'
import { buildDraftReview, type DraftReviewData, type PublishRequirements } from '@/services/ai/draft-review'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { emitWorkflowPublished } from '@/services/event-emitter'
import { evaluatePublishGate } from '@/services/workflow-publish-gate'
import { parseBuildableDefinition } from './mcp-build-tools'
import { assertNoPlaceholders } from './mcp-inspect-tools'
import { McpToolError, type McpToolContext, type McpToolDefinition } from './mcp-protocol'

/**
 * MCP tools that let an assistant save and publish a workflow. They apply the same rules as the
 * REST routes (the same schemas, DAG validation, plan limit and publish gate) and add three of
 * their own:
 *  - the token owner must be an active organization owner or admin, as for the REST routes;
 *  - an assistant may only edit a workflow that is switched off, so it cannot quietly change a
 *    live one;
 *  - publishing never accepts a self-confirmation. If the workflow writes to another app without a
 *    Human Approval step, or moves money, a person must publish it in LaylaFlow.
 */

/** Most workflows one token may add to its own run allowlist (the column holds at most 50). */
const MAX_TOKEN_ALLOWLIST = 50

export interface WorkflowRow {
  id: string
  projectId: string
  name: string
  isActive: boolean
  isValid: boolean
  validationErrors: unknown[]
  version: number
  definition: unknown
}

export type ReviewEvidence = Pick<DraftReviewData, 'credentials' | 'customConnectors' | 'workflows'>

export interface BuildWriteDeps {
  /** Role of the token owner in the organization, or null when they are not an active member. */
  getRole(userId: string, orgId: string): Promise<string | null>
  projectInOrg(projectId: string, orgId: string): Promise<boolean>
  loadWorkflow(workflowId: string, orgId: string): Promise<WorkflowRow | null>
  createWorkflow(params: { workflowId: string; projectId: string; name: string; description: string; definition: WorkflowDefinition; isValid: boolean; validationErrors: unknown[]; userId: string }): Promise<Record<string, unknown> | null>
  saveRevision(params: { workflowId: string; definition: WorkflowDefinition; version: number; userId: string; isValid: boolean; validationErrors: unknown[]; name: string | null; description: string | null }): Promise<Record<string, unknown> | null>
  updateMetadata(params: { workflowId: string; userId: string; name: string | null; description: string | null; isActive: boolean | null }): Promise<Record<string, unknown> | null>
  /** Promote the saved draft to what production serves (the publish_workflow RPC). */
  promoteDraft(params: { workflowId: string; userId: string }): Promise<Record<string, unknown> | null>
  loadReviewEvidence(projectId: string, orgId: string): Promise<ReviewEvidence | null>
  checkActiveLimit(orgId: string): Promise<{ allowed: boolean; reason?: string }>
  /** Adds a workflow id to the token's run allowlist. Returns false when it could not be added. */
  allowTokenToRun(tokenId: string, orgId: string, workflowId: string): Promise<boolean>
  afterPublish(params: { orgId: string; projectId: string; workflowId: string; workflowName: string; userId: string; publishedVersion?: number | null }): Promise<void>
  audit(entry: { orgId: string; userId: string; apiTokenId: string; action: string; workflowId: string; metadata?: Record<string, unknown> }): Promise<void>
}

export const defaultBuildWriteDeps: BuildWriteDeps = {
  async getRole(userId, orgId) {
    const { data, error } = await safeSingle<Record<string, unknown>>(
      supabaseAdmin.from(TABLES.organization_members).select('role,status').eq('user_id', userId).eq('org_id', orgId).eq('status', 'active'),
    )
    if (error || !data) return null
    return String(data.role || 'member')
  },
  async projectInOrg(projectId, orgId) {
    return (await getOrgProjectIds(orgId)).includes(projectId)
  },
  async loadWorkflow(workflowId, orgId) {
    const row = await verifyOrgAccess(TABLES.workflows, workflowId, orgId)
    if (!row) return null
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      name: String(row.name ?? ''),
      isActive: Boolean(row.is_active),
      isValid: Boolean(row.is_valid),
      validationErrors: Array.isArray(row.validation_errors) ? row.validation_errors : [],
      version: typeof row.version === 'number' ? row.version : 0,
      definition: row.definition,
    }
  },
  async createWorkflow(p) {
    const { data, error } = await supabaseAdmin.rpc('create_workflow_with_version', {
      p_workflow_id: p.workflowId,
      p_project_id: p.projectId,
      p_name: p.name,
      p_description: p.description,
      p_definition: p.definition,
      p_is_valid: p.isValid,
      p_validation_errors: p.validationErrors,
      p_user_id: p.userId,
      p_actor_user_id: p.userId,
    })
    return error || !data ? null : data as Record<string, unknown>
  },
  async saveRevision(p) {
    const { data, error } = await supabaseAdmin.rpc('save_workflow_revision', {
      p_workflow_id: p.workflowId,
      p_definition: p.definition,
      p_version: p.version,
      p_user_id: p.userId,
      p_actor_user_id: p.userId,
      p_is_active: false,
      p_is_valid: p.isValid,
      p_validation_errors: p.validationErrors,
      p_name: p.name,
      p_description: p.description,
    })
    return error || !data ? null : data as Record<string, unknown>
  },
  async updateMetadata(p) {
    const { data, error } = await supabaseAdmin.rpc('update_workflow_metadata', {
      p_workflow_id: p.workflowId,
      p_actor_user_id: p.userId,
      p_name: p.name,
      p_description: p.description,
      p_is_active: p.isActive,
    })
    return error || !data ? null : data as Record<string, unknown>
  },
  async promoteDraft(p) {
    const { data, error } = await supabaseAdmin.rpc('publish_workflow', {
      p_workflow_id: p.workflowId,
      p_actor_user_id: p.userId,
      p_is_valid: true,
      p_validation_errors: [],
    })
    return error || !data ? null : data as Record<string, unknown>
  },
  async loadReviewEvidence(projectId, orgId) {
    const [credentials, connectors, workflows] = await Promise.all([
      supabaseAdmin.from(TABLES.credentials).select('id,integration_id,name,auth_type,is_valid').eq('project_id', projectId),
      supabaseAdmin.from(TABLES.custom_connectors).select('id,name,base_url,auth_type,status,operations').eq('org_id', orgId),
      supabaseAdmin.from(TABLES.workflows).select('id,name,is_active,is_valid').eq('project_id', projectId),
    ])
    if (credentials.error || connectors.error || workflows.error) return null
    return {
      credentials: (credentials.data || []) as ReviewEvidence['credentials'],
      customConnectors: (connectors.data || []) as ReviewEvidence['customConnectors'],
      workflows: (workflows.data || []) as ReviewEvidence['workflows'],
    }
  },
  async checkActiveLimit(orgId) {
    const check = await checkActiveWorkflowLimit(orgId)
    return { allowed: check.allowed, reason: check.reason }
  },
  async allowTokenToRun(tokenId, orgId, workflowId) {
    const { data, error } = await safeSingle<Record<string, unknown>>(
      supabaseAdmin.from(TABLES.api_tokens).select('mcp_allowed_workflow_ids').eq('id', tokenId).eq('org_id', orgId).is('revoked_at', null),
    )
    if (error || !data || !Array.isArray(data.mcp_allowed_workflow_ids)) return false
    const current = data.mcp_allowed_workflow_ids.map(String)
    if (current.includes(workflowId)) return true
    if (current.length >= MAX_TOKEN_ALLOWLIST) return false
    const { error: updateError } = await supabaseAdmin.from(TABLES.api_tokens)
      .update({ mcp_allowed_workflow_ids: [...current, workflowId] })
      .eq('id', tokenId).eq('org_id', orgId).is('revoked_at', null)
    return !updateError
  },
  async afterPublish(p) {
    await emitWorkflowPublished({ orgId: p.orgId, projectId: p.projectId, workflowId: p.workflowId, workflowName: p.workflowName, publishedBy: p.userId, publishedVersion: p.publishedVersion ?? null })
    await clearPlanPauseFlag(p.workflowId)
  },
  async audit(entry) {
    await writeAuditLog({
      orgId: entry.orgId,
      userId: entry.userId,
      action: entry.action,
      resourceType: 'workflow',
      resourceId: entry.workflowId,
      metadata: { apiTokenId: entry.apiTokenId, ...(entry.metadata ?? {}) },
    })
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

async function requireBuilder(deps: BuildWriteDeps, ctx: McpToolContext): Promise<void> {
  const role = await deps.getRole(ctx.userId, ctx.orgId)
  if (role !== 'owner' && role !== 'admin') {
    throw new McpToolError('Only an organization owner or admin can create or publish workflows, and this token belongs to someone else')
  }
}

/** Audit failures must not undo a save that already happened. */
async function auditQuietly(deps: BuildWriteDeps, entry: Parameters<BuildWriteDeps['audit']>[0]): Promise<void> {
  try { await deps.audit(entry) } catch { /* the save already succeeded */ }
}

/** Plain-English list of the writes a person has to look at. */
function describeWrites(writes: Array<{ label: string; summary: string }>): string {
  return writes.slice(0, 10).map(w => `${w.label}: ${w.summary}`).join('; ')
}

const CreateArgs = z.object({
  projectId: z.string().min(1).max(200),
  name: z.string(),
  description: z.string().optional(),
  definition: z.record(z.string(), z.unknown()),
}).strict()

const UpdateArgs = z.object({
  workflowId: z.string().min(1).max(200),
  name: z.string().optional(),
  description: z.string().optional(),
  definition: z.record(z.string(), z.unknown()).optional(),
}).strict()

const PublishArgs = z.object({ workflowId: z.string().min(1).max(200) }).strict()

export function createBuildWriteTools(deps: BuildWriteDeps = defaultBuildWriteDeps): McpToolDefinition[] {
  const createWorkflowTool: McpToolDefinition = {
    name: 'create_workflow',
    title: 'Create a workflow',
    description: 'Save a new workflow, switched off. Call validate_workflow first and fix every error. The result says whether the workflow is valid and what to do next. Use publish_workflow to switch it on. If this token may run workflows, the new workflow is added to its run list so it can be tested after publishing.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'The project to create the workflow in.' },
        name: { type: 'string', description: 'A short plain name.' },
        description: { type: 'string' },
        definition: { type: 'object', description: 'The workflow definition: nodes, edges and variables.' },
      },
      required: ['projectId', 'name', 'definition'],
      additionalProperties: false,
    },
    requiredScopes: ['workflows:write'],
    async run(rawArgs, ctx) {
      const args = parseArgs(CreateArgs, rawArgs)
      assertNoPlaceholders(args.definition)
      await requireBuilder(deps, ctx)
      const meta = CreateWorkflowSchema.safeParse({ projectId: args.projectId, name: args.name, description: args.description ?? '' })
      if (!meta.success) {
        const issue = meta.error.issues[0]
        throw new McpToolError(`Invalid ${issue?.path.join('.') || 'arguments'}: ${issue?.message ?? 'invalid value'}`)
      }
      if (!(await deps.projectInOrg(meta.data.projectId, ctx.orgId))) throw new McpToolError('Project not found in this organization')
      const definition = parseBuildableDefinition(args.definition)
      const validation = validateWorkflowDAG(definition)

      const workflowId = `wf-${crypto.randomUUID()}`
      const saved = await deps.createWorkflow({
        workflowId,
        projectId: meta.data.projectId,
        name: meta.data.name,
        description: meta.data.description ?? '',
        definition,
        isValid: validation.isValid,
        validationErrors: validation.errors,
        userId: ctx.userId,
      })
      if (!saved) throw new McpToolError('Failed to create the workflow')

      let canTest = false
      if (ctx.scopes.includes('mcp:execute')) {
        try { canTest = await deps.allowTokenToRun(ctx.apiTokenId, ctx.orgId, workflowId) } catch { canTest = false }
      }
      await auditQuietly(deps, { orgId: ctx.orgId, userId: ctx.userId, apiTokenId: ctx.apiTokenId, action: 'mcp.workflow_create', workflowId, metadata: { valid: validation.isValid } })
      return {
        data: {
          workflowId,
          active: false,
          valid: validation.isValid,
          errors: validation.errors,
          warnings: validation.warnings,
          addedToRunList: canTest,
          next: validation.isValid
            ? 'Call publish_workflow to switch it on. If it writes to another app without a Human Approval step, a person must publish it in LaylaFlow.'
            : 'Fix the errors with update_workflow before publishing.',
        },
      }
    },
  }

  const updateWorkflowTool: McpToolDefinition = {
    name: 'update_workflow',
    title: 'Update a workflow',
    description: 'Change the name, description or definition of a workflow that is switched off. A live workflow cannot be edited by an assistant: a person must switch it off in LaylaFlow first. Call validate_workflow before saving.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        definition: { type: 'object', description: 'The full new definition. It replaces the current one.' },
      },
      required: ['workflowId'],
      additionalProperties: false,
    },
    requiredScopes: ['workflows:write'],
    async run(rawArgs, ctx) {
      const args = parseArgs(UpdateArgs, rawArgs)
      if (args.definition !== undefined) assertNoPlaceholders(args.definition)
      if (args.name === undefined && args.description === undefined && args.definition === undefined) {
        throw new McpToolError('No workflow fields to update')
      }
      await requireBuilder(deps, ctx)
      const workflow = await deps.loadWorkflow(args.workflowId, ctx.orgId)
      if (!workflow) throw new McpToolError('Workflow not found')
      if (workflow.isActive) {
        throw new McpToolError('This workflow is live. A person must switch it off in LaylaFlow before an assistant can change it.')
      }
      let name: string | null = null
      let description: string | null = null
      if (args.name !== undefined || args.description !== undefined) {
        const meta = CreateWorkflowSchema.safeParse({ projectId: workflow.projectId, name: args.name ?? (workflow.name || 'Workflow'), description: args.description ?? '' })
        if (!meta.success) {
          const issue = meta.error.issues[0]
          throw new McpToolError(`Invalid ${issue?.path.join('.') || 'arguments'}: ${issue?.message ?? 'invalid value'}`)
        }
        name = args.name !== undefined ? meta.data.name : null
        description = args.description !== undefined ? (meta.data.description ?? '') : null
      }

      if (args.definition !== undefined) {
        const definition = parseBuildableDefinition(args.definition)
        const validation = validateWorkflowDAG(definition)
        const saved = await deps.saveRevision({
          workflowId: workflow.id, definition, version: workflow.version + 1, userId: ctx.userId,
          isValid: validation.isValid, validationErrors: validation.errors, name, description,
        })
        if (!saved) throw new McpToolError('Failed to update the workflow')
        await auditQuietly(deps, { orgId: ctx.orgId, userId: ctx.userId, apiTokenId: ctx.apiTokenId, action: 'mcp.workflow_update', workflowId: workflow.id, metadata: { revision: workflow.version + 1, valid: validation.isValid } })
        return { data: { workflowId: workflow.id, active: false, valid: validation.isValid, errors: validation.errors, warnings: validation.warnings, version: workflow.version + 1 } }
      }

      const saved = await deps.updateMetadata({ workflowId: workflow.id, userId: ctx.userId, name, description, isActive: null })
      if (!saved) throw new McpToolError('Failed to update the workflow')
      await auditQuietly(deps, { orgId: ctx.orgId, userId: ctx.userId, apiTokenId: ctx.apiTokenId, action: 'mcp.workflow_update', workflowId: workflow.id, metadata: { metadataOnly: true } })
      return { data: { workflowId: workflow.id, active: false, valid: workflow.isValid } }
    },
  }

  const publishWorkflowTool: McpToolDefinition = {
    name: 'publish_workflow',
    title: 'Publish a workflow',
    description: 'Switch a valid workflow on. The same publish checks as in LaylaFlow apply. If the workflow writes to another app without a Human Approval step, or moves money, this tool refuses and says what a person has to confirm in LaylaFlow. An assistant cannot confirm for them. Use run_workflow afterwards to test it.',
    inputSchema: {
      type: 'object',
      properties: { workflowId: { type: 'string' } },
      required: ['workflowId'],
      additionalProperties: false,
    },
    requiredScopes: ['workflows:write'],
    async run(rawArgs, ctx) {
      const args = parseArgs(PublishArgs, rawArgs)
      await requireBuilder(deps, ctx)
      const workflow = await deps.loadWorkflow(args.workflowId, ctx.orgId)
      if (!workflow) throw new McpToolError('Workflow not found')
      if (workflow.isActive) return { data: { workflowId: workflow.id, active: true, message: 'Already live.' } }
      if (!workflow.isValid) {
        throw new McpToolError(`This workflow has errors and cannot be switched on: ${JSON.stringify(workflow.validationErrors).slice(0, 500)}`)
      }

      const stored = workflow.definition as { nodes?: unknown; edges?: unknown } | null | undefined
      if (!stored || typeof stored !== 'object' || !Array.isArray(stored.nodes) || !Array.isArray(stored.edges)) {
        throw new McpToolError('The stored workflow definition is malformed. Save it again with update_workflow.')
      }
      const evidence = await deps.loadReviewEvidence(workflow.projectId, ctx.orgId)
      if (!evidence) throw new McpToolError('Unable to load the evidence needed to check this workflow. Try again.')
      const review = buildDraftReview(stored as Pick<WorkflowDefinition, 'nodes' | 'edges'> as WorkflowDefinition, {
        credentials: evidence.credentials,
        customConnectors: evidence.customConnectors,
        workflows: evidence.workflows,
        excludeWorkflowId: workflow.id,
        localRagProvider: Boolean(process.env.LAYLAFLOW_LOCAL_AI_BASE_URL),
      })
      const requirements: PublishRequirements = review.publishRequirements

      const decision = evaluatePublishGate(requirements, { confirmPublish: undefined, mfaCode: undefined, hasVerifiedFactors: false, isApiToken: true })
      if (!decision.ok) {
        await auditQuietly(deps, {
          orgId: ctx.orgId, userId: ctx.userId, apiTokenId: ctx.apiTokenId, action: 'workflow.publish_gate', workflowId: workflow.id,
          metadata: { requiresMfaStepUp: requirements.requiresMfaStepUp, requiresExplicitConfirmation: requirements.requiresExplicitConfirmation, refusedForAssistant: true },
        })
        const writes = decision.unapprovedWrites.length ? decision.unapprovedWrites : decision.mfaStepUpWrites
        throw new McpToolError(`A person must publish this workflow in LaylaFlow. ${decision.message} Steps to review: ${describeWrites(writes)}. Adding a Human Approval step before each of them lets an assistant publish it.`)
      }

      const limit = await deps.checkActiveLimit(ctx.orgId)
      if (!limit.allowed) throw new McpToolError(limit.reason ?? 'The plan limit for active workflows is reached')

      // Draft / publish model: promote the saved draft (published_definition
      // gets stamped and is_active flips true in one RPC), never a metadata
      // toggle — the assistant's last revision is what goes live.
      const published = await deps.promoteDraft({ workflowId: workflow.id, userId: ctx.userId })
      if (!published) throw new McpToolError('Failed to publish the workflow')
      try {
        await deps.afterPublish({
          orgId: ctx.orgId, projectId: workflow.projectId, workflowId: workflow.id, workflowName: workflow.name, userId: ctx.userId,
          publishedVersion: typeof published.published_version === 'number' ? published.published_version : null,
        })
      } catch { /* the workflow is live; follow-up bookkeeping must not undo that */ }
      await auditQuietly(deps, { orgId: ctx.orgId, userId: ctx.userId, apiTokenId: ctx.apiTokenId, action: 'mcp.workflow_publish', workflowId: workflow.id })
      return { data: { workflowId: workflow.id, active: true, message: 'The workflow is live. Use run_workflow to test it.' } }
    },
  }

  return [createWorkflowTool, updateWorkflowTool, publishWorkflowTool]
}

export const LAYLAFLOW_MCP_BUILD_WRITE_TOOLS: readonly McpToolDefinition[] = createBuildWriteTools()
