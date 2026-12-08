import { createHandlers, ok, notFound, serverError, rateLimited, serviceUnavailable, requireOrgRole, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { redactSensitive } from '@/lib/redaction'
import { decodeSensitiveField } from '@/services/data-encryption'
import { checkRateLimit } from '@/services/rate-limiter'
import { evaluateWorkflowRun, type RunEvalAiCostRow, type RunEvalNodeRow } from '@/services/workflow-run-eval'
import { WorkflowDefinitionSchema } from '@/lib/validations'
import type { WorkflowDefinition } from '@/lib/types'
import logger from '@/lib/logger'

/**
 * GET /api/v1/executions/[id]/eval — the run-level evaluation ("AI you can
 * approve", Play 3). After a workflow execution finishes, this returns the
 * evidence a reviewer needs to trust the run: what every executed node did
 * to the outside world (canonical classifyNodeSideEffect classes), whether
 * every approval-requiring write actually ran behind a human approval node,
 * whether schema-enforced AI steps held their declared output contract,
 * whether retries stayed inside budget, and what the run's AI steps cost —
 * rolled up from the ai_budget_reservations ledger the execution engine
 * already finalized (run_id prefix `${executionId}:`). Unknown prices stay
 * NULL and are counted, never guessed.
 *
 * The definition under judgment is the one the run actually executed: the
 * execution row's workflow_definition snapshot (0004). If an old row has no
 * snapshot, the workflow's current definition is used and flagged honestly
 * as current_definition. No raw node output is echoed — the report carries
 * statuses, durations, redacted error summaries, and typed cost facts only.
 *
 * Read-only, org-scoped through verifyOrgAccess, members and above.
 */
const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied

    try {
      const limit = await checkRateLimit(`execution-eval:${ctx.userId}`, 60, 60_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('Run evaluation is temporarily unavailable')
    }

    const execution = await verifyOrgAccess(TABLES.executions, params.id, ctx.orgId)
    if (!execution) return notFound('Execution not found')

    const [nodesResult, costResult] = await Promise.all([
      supabaseAdmin
        .from(TABLES.node_executions)
        .select('id, node_id, node_type, status, output, error, started_at, finished_at, duration_ms, retry_count, max_retries')
        .eq('execution_id', params.id)
        .order('started_at', { ascending: true }),
      supabaseAdmin
        .from('ai_budget_reservations')
        .select('run_id, operation, provider, model, reserved_tokens, actual_tokens, status, estimated_cost_microusd, cost_status')
        .eq('org_id', ctx.orgId)
        .like('run_id', `${params.id}:%`),
    ])
    if (nodesResult.error) {
      logger.error({ executionId: params.id, error: nodesResult.error }, 'Run evaluation could not load node executions')
      return serverError('Could not load the run\u2019s node executions')
    }
    if (costResult.error) {
      logger.error({ executionId: params.id, error: costResult.error }, 'Run evaluation could not load the AI cost ledger rows')
      return serverError('Could not load the run\u2019s AI cost ledger rows')
    }

    // Node rows are sealed at rest; decode before redaction, then redact —
    // the same read discipline the execution detail route applies. The eval
    // service reads only typed facts from these shapes.
    const nodeRows: RunEvalNodeRow[] = (nodesResult.data || []).map((row: Record<string, unknown>) => ({
      id: String(row.id),
      nodeId: String(row.node_id),
      nodeType: String(row.node_type),
      status: String(row.status),
      durationMs: typeof row.duration_ms === 'number' ? row.duration_ms : null,
      retryCount: typeof row.retry_count === 'number' ? row.retry_count : 0,
      maxRetries: typeof row.max_retries === 'number' ? row.max_retries : 0,
      error: redactSensitive(decodeSensitiveField('node_executions', 'error', row.error)),
      output: asRecord(redactSensitive(decodeSensitiveField('node_executions', 'output', row.output))),
    }))

    const costRows: RunEvalAiCostRow[] = (costResult.data || []).map((row: Record<string, unknown>) => ({
      runId: String(row.run_id),
      operation: String(row.operation || ''),
      provider: typeof row.provider === 'string' ? row.provider : null,
      model: typeof row.model === 'string' ? row.model : null,
      reservedTokens: typeof row.reserved_tokens === 'number' ? row.reserved_tokens : 0,
      actualTokens: typeof row.actual_tokens === 'number' ? row.actual_tokens : null,
      status: String(row.status || 'reserved'),
      estimatedCostMicrousd: typeof row.estimated_cost_microusd === 'number' ? row.estimated_cost_microusd : null,
      costStatus: String(row.cost_status || 'usage_incomplete'),
    }))

    // The definition the run actually executed lives on the execution row
    // (0004 snapshot). Fall back honestly to the current definition.
    let definition: WorkflowDefinition | null = null
    let definitionSource: 'execution_snapshot' | 'current_definition' | 'unavailable' = 'unavailable'
    const snapshot = execution.workflow_definition
    if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) && Array.isArray((snapshot as Record<string, unknown>).nodes)) {
      const parsed = WorkflowDefinitionSchema.safeParse(snapshot)
      if (parsed.success) {
        definition = parsed.data as WorkflowDefinition
        definitionSource = 'execution_snapshot'
      }
    }
    if (!definition) {
      const workflow = await verifyOrgAccess(TABLES.workflows, String(execution.workflow_id), ctx.orgId)
      if (workflow?.definition && typeof workflow.definition === 'object') {
        const parsed = WorkflowDefinitionSchema.safeParse(workflow.definition)
        if (parsed.success) {
          definition = parsed.data as WorkflowDefinition
          definitionSource = 'current_definition'
        }
      }
    }

    const executionError = redactSensitive(decodeSensitiveField('executions', 'error', execution.error))

    return ok(
      evaluateWorkflowRun({
        execution: {
          id: String(execution.id),
          workflowId: String(execution.workflow_id),
          status: String(execution.status),
          triggeredBy: String(execution.triggered_by || 'manual'),
          workflowVersion: typeof execution.workflow_version === 'number' ? execution.workflow_version : null,
          durationMs: typeof execution.duration_ms === 'number' ? execution.duration_ms : null,
          timeoutMs: typeof execution.timeout_ms === 'number' ? execution.timeout_ms : null,
          startedAt: typeof execution.started_at === 'string' ? execution.started_at : null,
          finishedAt: typeof execution.finished_at === 'string' ? execution.finished_at : null,
          error: executionError,
        },
        definition: definition ? { nodes: definition.nodes, edges: definition.edges } : null,
        definitionSource,
        nodeExecutions: nodeRows,
        aiCostRows: costRows,
      }),
    )
  },
})

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export const { GET } = handlers
