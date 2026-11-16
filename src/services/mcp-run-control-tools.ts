import { z } from 'zod'
import { verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { writeAuditLog } from '@/services/audit-log'
import { cancelExecution } from '@/services/execution-engine'
import { findUnsafeWorkflowRetryNode } from '@/services/execution-retry-policy'
import { McpToolError, type McpToolContext, type McpToolDefinition } from './mcp-protocol'
import { decodeSensitiveField } from './data-encryption'
import { supabaseRunGateStore, type RunGateStore } from './mcp-run-requests'
import { runWorkflowTool } from './mcp-run-tool'

function parse<T extends z.ZodType>(schema: T, args: Record<string, unknown>): z.infer<T> {
  const parsed = schema.safeParse(args)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new McpToolError(`Invalid ${issue?.path.join('.') || 'arguments'}: ${issue?.message ?? 'invalid value'}`)
  }
  return parsed.data
}

const NOT_YOURS = 'This execution was not started by this token'
const CANCELLABLE = ['pending', 'running', 'interrupted', 'waiting']

export interface OwnedExecution {
  id: string
  workflowId: string
  status: string
  triggerData: Record<string, unknown>
}

export interface RunControlDeps {
  /** The execution, only when it is in this organization AND was started by this token. */
  loadOwnedExecution(executionId: string, tokenId: string, orgId: string): Promise<OwnedExecution | null>
  /** True when an earlier step of the run may already have caused an external side effect. */
  hasUnsafeRetryNode(executionId: string): Promise<boolean>
  cancel(executionId: string): Promise<void>
  audit(entry: { orgId: string; userId: string; apiTokenId: string; action: string; executionId: string }): Promise<void>
  gate: RunGateStore
  /** Starts (or queues) the run using the same path as run_workflow. */
  run(args: Record<string, unknown>, ctx: McpToolContext): Promise<{ data: unknown }>
}

export const defaultRunControlDeps: RunControlDeps = {
  async loadOwnedExecution(executionId, tokenId, orgId) {
    // Org check first (the executions table has no org column), then the token check on the key
    // that run_workflow stamps ("mcp:<tokenId>:<key>"). Runs the token did not start look absent.
    const scoped = await verifyOrgAccess(TABLES.executions, executionId, orgId)
    if (!scoped) return null
    const { data, error } = await supabaseAdmin.from(TABLES.executions)
      .select('id,workflow_id,status,trigger_data,trigger_idempotency_key').eq('id', executionId).maybeSingle()
    if (error || !data) return null
    const key = (data as Record<string, unknown>).trigger_idempotency_key
    if (typeof key !== 'string' || !key.startsWith(`mcp:${tokenId}:`)) return null
    const row = data as Record<string, unknown>
    const decodedTriggerData = decodeSensitiveField('executions', 'trigger_data', row.trigger_data)
    const triggerData = decodedTriggerData && typeof decodedTriggerData === 'object' && !Array.isArray(decodedTriggerData) ? decodedTriggerData as Record<string, unknown> : {}
    return { id: String(row.id), workflowId: String(row.workflow_id), status: String(row.status), triggerData }
  },
  async hasUnsafeRetryNode(executionId) {
    const { data, error } = await supabaseAdmin.from(TABLES.node_executions).select('node_type, status, input, error').eq('execution_id', executionId)
    if (error) throw new Error('Could not read the previous run')
    const decoded = (data || []).map((row: Record<string, unknown>) => ({
      ...row,
      input: decodeSensitiveField('node_executions', 'input', row.input),
      error: decodeSensitiveField('node_executions', 'error', row.error),
    }))
    return Boolean(findUnsafeWorkflowRetryNode(decoded))
  },
  cancel: cancelExecution,
  async audit(entry) {
    await writeAuditLog({
      orgId: entry.orgId, userId: entry.userId, action: entry.action, resourceType: 'execution', resourceId: entry.executionId,
      metadata: { apiTokenId: entry.apiTokenId },
    })
  },
  gate: supabaseRunGateStore,
  run: (args, ctx) => runWorkflowTool.run(args, ctx) as Promise<{ data: unknown }>,
}

const GetRunRequestArgs = z.object({ requestId: z.string().min(1).max(100) }).strict()
const ExecutionArgs = z.object({ executionId: z.string().min(1).max(200) }).strict()
const RetryArgs = z.object({
  executionId: z.string().min(1).max(200),
  idempotencyKey: z.string().min(1).max(128).refine((value) => !/[\r\n]/.test(value), { message: 'must not contain line breaks' }),
}).strict()

export function createGetRunRequestTool(deps: Pick<RunControlDeps, 'gate'> = defaultRunControlDeps): McpToolDefinition {
  return {
    name: 'get_run_request',
    title: 'Get run request',
    description: 'Check a run that is waiting for approval. Returns its status (pending, starting, started, failed, rejected or expired) and the executionId once it has started.',
    inputSchema: { type: 'object', properties: { requestId: { type: 'string', description: 'The requestId returned by run_workflow.' } }, required: ['requestId'], additionalProperties: false },
    requiredScopes: ['mcp:execute'],
    async run(rawArgs, ctx) {
      const args = parse(GetRunRequestArgs, rawArgs)
      let row
      try { row = await deps.gate.getForToken(ctx.apiTokenId, ctx.orgId, args.requestId) } catch { throw new McpToolError('Could not read the run request') }
      // Requests of other tokens look the same as missing ones.
      if (!row) throw new McpToolError('Run request not found')
      return { data: { requestId: row.id, workflowId: row.workflowId, status: row.status, ...(row.executionId ? { executionId: row.executionId } : {}), ...(row.status === 'failed' && row.error ? { error: row.error } : {}) } }
    },
  }
}

export function createCancelExecutionTool(deps: RunControlDeps = defaultRunControlDeps): McpToolDefinition {
  return {
    name: 'cancel_execution',
    title: 'Cancel execution',
    description: 'Stop an execution that this token started and that is still pending, running, waiting or interrupted.',
    inputSchema: { type: 'object', properties: { executionId: { type: 'string' } }, required: ['executionId'], additionalProperties: false },
    requiredScopes: ['mcp:execute'],
    async run(rawArgs, ctx) {
      const args = parse(ExecutionArgs, rawArgs)
      const execution = await deps.loadOwnedExecution(args.executionId, ctx.apiTokenId, ctx.orgId)
      if (!execution) throw new McpToolError(NOT_YOURS)
      if (!CANCELLABLE.includes(execution.status)) throw new McpToolError(`This execution is already ${execution.status}`)
      try { await deps.cancel(execution.id) } catch (err) {
        logger.error({ err, executionId: execution.id }, 'MCP cancel_execution failed')
        throw new McpToolError('Could not cancel the execution')
      }
      try { await deps.audit({ orgId: ctx.orgId, userId: ctx.userId, apiTokenId: ctx.apiTokenId, action: 'mcp.execution_cancel', executionId: execution.id }) } catch (err) {
        logger.error({ err, executionId: execution.id }, 'Failed to write MCP cancel audit log')
      }
      return { data: { executionId: execution.id, status: 'cancelled' } }
    },
  }
}

export function createRetryExecutionTool(deps: RunControlDeps = defaultRunControlDeps): McpToolDefinition {
  return {
    name: 'retry_execution',
    title: 'Retry execution',
    description: 'Start a new run from a failed execution that this token started, with the same workflow and input. It follows every rule of run_workflow (enabled workflow, approval if required, rate limit) and is refused when an earlier step may already have sent an email, payment or other external change. idempotencyKey is required.',
    inputSchema: {
      type: 'object',
      properties: { executionId: { type: 'string' }, idempotencyKey: { type: 'string', maxLength: 128, description: 'Unique key for this retry, for example a UUID.' } },
      required: ['executionId', 'idempotencyKey'], additionalProperties: false,
    },
    requiredScopes: ['mcp:execute'],
    async run(rawArgs, ctx) {
      const args = parse(RetryArgs, rawArgs)
      const execution = await deps.loadOwnedExecution(args.executionId, ctx.apiTokenId, ctx.orgId)
      if (!execution) throw new McpToolError(NOT_YOURS)
      if (execution.status !== 'failed') throw new McpToolError('Only failed executions can be retried')
      let unsafe: boolean
      try { unsafe = await deps.hasUnsafeRetryNode(execution.id) } catch { throw new McpToolError('Could not check whether this run is safe to retry') }
      if (unsafe) throw new McpToolError('Retry is blocked because a previous step may already have performed an external side effect. Check the outcome in FlowPilot first.')
      return deps.run({ workflowId: execution.workflowId, triggerData: execution.triggerData, idempotencyKey: args.idempotencyKey }, ctx)
    },
  }
}

export const getRunRequestTool = createGetRunRequestTool()
export const cancelExecutionTool = createCancelExecutionTool()
export const retryExecutionTool = createRetryExecutionTool()
