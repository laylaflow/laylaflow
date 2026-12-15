import { z } from 'zod'
import { safeSingle, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { checkPlanLimit, checkPlanLimitForProject } from '@/lib/plan-limits'
import { writeAuditLog } from '@/services/audit-log'
import { IdempotencyConflictError, startExecution } from '@/services/execution-engine'
import { checkRateLimit } from '@/services/rate-limiter'
import { hashRunRequest, RunRequestCapError, supabaseRunGateStore, type RunGateStore } from './mcp-run-requests'
import { McpToolError, type McpToolContext, type McpToolDefinition } from './mcp-protocol'

// Same budget as the REST execute route so MCP cannot exceed the per-user cap.
const EXEC_LIMIT = parseInt(process.env.EXEC_RATE_LIMIT_PER_MIN || '20', 10)
const EXEC_WINDOW_MS = 60_000
// Keys are namespaced as "mcp:<tokenId>:<key>" and the engine allows 200 characters.
const MAX_IDEMPOTENCY_KEY = 128

export interface RunWorkflowDeps {
  /** Allowlist stored on the token. Null means it could not be read (fail closed). */
  loadAllowedWorkflowIds(tokenId: string, orgId: string): Promise<string[] | null>
  findWorkflow(workflowId: string, orgId: string): Promise<{ projectId: string } | null>
  checkRate(userId: string): Promise<boolean>
  /** Monthly plan cap, the same check the REST execute route makes. Must run before any run or approval request is created. */
  checkPlan(orgId: string): Promise<{ allowed: boolean; reason?: string }>
  start(params: { workflowId: string; projectId: string; userId: string; triggerData: Record<string, unknown>; idempotencyKey: string }): Promise<string>
  /** Approval gate. Left out only by tests that predate it; the default always has it. */
  gate?: RunGateStore
  audit(entry: { orgId: string; userId: string; apiTokenId: string; workflowId: string; executionId: string }): Promise<void>
}

export const defaultRunWorkflowDeps: RunWorkflowDeps = {
  gate: supabaseRunGateStore,
  async loadAllowedWorkflowIds(tokenId, orgId) {
    const { data, error } = await safeSingle<Record<string, unknown>>(
      supabaseAdmin.from(TABLES.api_tokens)
        .select('mcp_allowed_workflow_ids')
        .eq('id', tokenId).eq('org_id', orgId).is('revoked_at', null),
    )
    if (error || !data || !Array.isArray(data.mcp_allowed_workflow_ids)) return null
    return data.mcp_allowed_workflow_ids.map(String)
  },
  async findWorkflow(workflowId, orgId) {
    const workflow = await verifyOrgAccess(TABLES.workflows, workflowId, orgId)
    return workflow ? { projectId: String(workflow.project_id) } : null
  },
  async checkRate(userId) {
    return (await checkRateLimit(`exec:${userId}`, EXEC_LIMIT, EXEC_WINDOW_MS)).allowed
  },
  async checkPlan(orgId) {
    const result = await checkPlanLimit(orgId)
    return { allowed: result.allowed, reason: result.reason }
  },
  async start(params) {
    const plan = await checkPlanLimitForProject(params.projectId)
    if (!plan.allowed) throw new McpToolError(plan.reason ?? 'Plan run limit reached')
    return startExecution({
      workflowId: params.workflowId,
      projectId: params.projectId,
      userId: params.userId,
      triggeredBy: 'api',
      triggerData: params.triggerData,
      requireActive: true,
      // Production run: serve the published snapshot, not the canvas draft.
      definitionSource: 'published',
      triggerIdempotencyKey: params.idempotencyKey,
    })
  },
  async audit(entry) {
    await writeAuditLog({
      orgId: entry.orgId,
      userId: entry.userId,
      action: 'mcp.workflow_run',
      resourceType: 'workflow',
      resourceId: entry.workflowId,
      metadata: { apiTokenId: entry.apiTokenId, executionId: entry.executionId },
    })
  },
}

const RunWorkflowArgs = z.object({
  workflowId: z.string().min(1).max(200),
  triggerData: z.record(z.string(), z.unknown()).default({}).refine((value) => JSON.stringify(value).length <= 200_000, { message: 'Trigger data exceeds 200 KB' }),
  idempotencyKey: z.string().min(1).max(MAX_IDEMPOTENCY_KEY).refine((value) => !/[\r\n]/.test(value), { message: 'must not contain line breaks' }),
}).strict()

export function createRunWorkflowTool(deps: RunWorkflowDeps = defaultRunWorkflowDeps): McpToolDefinition {
  return {
    name: 'run_workflow',
    title: 'Run workflow',
    description: 'Start one workflow execution. Only workflows explicitly enabled for this token can be run, and the workflow must be active and valid. idempotencyKey is required: repeating a call with the same key and the same input returns the same execution instead of starting another. Use get_execution to check progress.',
    inputSchema: {
      type: 'object',
      properties: {
        workflowId: { type: 'string', description: 'Id of a workflow enabled for this token.' },
        triggerData: { type: 'object', description: 'Optional input passed to the workflow trigger.', additionalProperties: true },
        idempotencyKey: { type: 'string', maxLength: MAX_IDEMPOTENCY_KEY, description: 'Unique key for this run request, for example a UUID. Reuse it only to retry the same request.' },
      },
      required: ['workflowId', 'idempotencyKey'],
      additionalProperties: false,
    },
    requiredScopes: ['mcp:execute'],
    async run(rawArgs: Record<string, unknown>, ctx: McpToolContext) {
      const parsed = RunWorkflowArgs.safeParse(rawArgs)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        throw new McpToolError(`Invalid ${issue?.path.join('.') || 'arguments'}: ${issue?.message ?? 'invalid value'}`)
      }
      const args = parsed.data

      // Fail closed: an unreadable allowlist, an empty one, or a missing id all stop here
      // with the same message, so callers cannot probe which workflow ids exist.
      const allowed = await deps.loadAllowedWorkflowIds(ctx.apiTokenId, ctx.orgId)
      if (!allowed || !allowed.includes(args.workflowId)) {
        throw new McpToolError('This workflow is not enabled for this token')
      }

      const workflow = await deps.findWorkflow(args.workflowId, ctx.orgId)
      if (!workflow) throw new McpToolError('This workflow is not enabled for this token')

      let withinLimit: boolean
      try { withinLimit = await deps.checkRate(ctx.userId) } catch { throw new McpToolError('Execution rate limiter unavailable. Try again later.') }
      if (!withinLimit) throw new McpToolError('Execution rate limit reached. Try again in a minute.')

      // Plan cap, same as REST. Fail closed: if it cannot be verified, nothing is queued or started.
      let plan: { allowed: boolean; reason?: string }
      try { plan = await deps.checkPlan(ctx.orgId) } catch { throw new McpToolError('Plan limits could not be verified. Try again later.') }
      if (!plan.allowed) throw new McpToolError(plan.reason ?? 'Plan limit reached')

      if (deps.gate) {
        let needsApproval: boolean | null
        try { needsApproval = await deps.gate.needsApproval(ctx.apiTokenId, ctx.orgId) } catch { needsApproval = null }
        // Fail closed: if the setting cannot be read, nothing runs.
        if (needsApproval === null) throw new McpToolError('Could not check this token\'s approval setting. Try again later.')
        if (needsApproval) {
          const requestSha256 = hashRunRequest(args.workflowId, args.triggerData)
          let queued: Awaited<ReturnType<RunGateStore['createRequest']>>
          try {
            queued = await deps.gate.createRequest({
              orgId: ctx.orgId, tokenId: ctx.apiTokenId, workflowId: args.workflowId, projectId: workflow.projectId,
              triggerData: args.triggerData, requestSha256, idempotencyKey: args.idempotencyKey, requestedBy: ctx.userId,
            })
          } catch (error) {
            if (error instanceof RunRequestCapError) throw new McpToolError(error.message)
            logger.error({ err: error, workflowId: args.workflowId, apiTokenId: ctx.apiTokenId }, 'MCP run_workflow could not queue a run request')
            throw new McpToolError('Could not queue the run for approval')
          }
          if (queued.row.requestSha256 !== requestSha256) {
            throw new McpToolError('This idempotencyKey was already used for a different request. Use a new key.')
          }
          return { data: { status: queued.row.status === 'pending' ? 'pending_approval' : queued.row.status, requestId: queued.row.id, ...(queued.row.executionId ? { executionId: queued.row.executionId } : {}), ...(queued.row.status === 'pending' ? { message: 'An owner or admin must approve this run. Use get_run_request to check the outcome.' } : {}) } }
        }
      }

      let executionId: string
      try {
        executionId = await deps.start({
          workflowId: args.workflowId,
          projectId: workflow.projectId,
          userId: ctx.userId,
          triggerData: args.triggerData,
          idempotencyKey: `mcp:${ctx.apiTokenId}:${args.idempotencyKey}`,
        })
      } catch (error) {
        if (error instanceof IdempotencyConflictError) throw new McpToolError(error.message)
        if (error instanceof McpToolError) throw error
        // Inactive or invalid workflows and bad trigger data are expected, user-fixable failures.
        const message = error instanceof Error ? error.message : ''
        if (/not active|inactive|invalid|not valid|Invalid trigger data/i.test(message)) throw new McpToolError(message.slice(0, 300))
        logger.error({ err: error, workflowId: args.workflowId, apiTokenId: ctx.apiTokenId }, 'MCP run_workflow failed')
        throw new McpToolError('Could not start the workflow')
      }

      try {
        await deps.audit({ orgId: ctx.orgId, userId: ctx.userId, apiTokenId: ctx.apiTokenId, workflowId: args.workflowId, executionId })
      } catch (err) {
        // The run already started. Log loudly rather than report a failure for a live execution.
        logger.error({ err, executionId, workflowId: args.workflowId }, 'Failed to write MCP workflow run audit log')
      }
      return { data: { executionId, status: 'started' } }
    },
  }
}

export const runWorkflowTool = createRunWorkflowTool()
