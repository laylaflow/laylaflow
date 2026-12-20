// Error Trigger dispatch. When a run in an organization fails or times out, every active workflow in
// the same organization that contains an enabled error_trigger node is started with that failure.
//
// Loop guard: a run that was itself started by an error_trigger never dispatches error triggers, so an
// error workflow that fails cannot trigger itself or a chain of error workflows. Each (failed run,
// target workflow) pair is also idempotent, so a retried terminal event starts the error workflow once.
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import type { WorkflowDefinition } from '@/lib/types'
import { startExecution } from './execution-engine'

export const ERROR_TRIGGER_TRIGGERED_BY = 'error'
const MAX_ORG_WORKFLOWS = 500

/** A run started by an error_trigger must not dispatch error triggers. */
export function mayDispatchErrorTriggers(failedRun: { triggeredBy?: string | null }): boolean {
  return failedRun.triggeredBy !== ERROR_TRIGGER_TRIGGERED_BY
}

export function idempotencyKeyFor(failedExecutionId: string, targetWorkflowId: string): string {
  return `error:${failedExecutionId}:${targetWorkflowId}`
}

export function definitionHasEnabledErrorTrigger(definition: unknown): boolean {
  const nodes = (definition as { nodes?: unknown } | null)?.nodes
  if (!Array.isArray(nodes)) return false
  return nodes.some(node => {
    if (!node || typeof node !== 'object') return false
    const typed = node as { type?: unknown; data?: unknown }
    if (typed.type !== 'error_trigger') return false
    const data = (typed.data && typeof typed.data === 'object' ? typed.data : {}) as Record<string, unknown>
    return data.enabled !== false
  })
}

export async function dispatchErrorTriggers(input: {
  orgId: string
  failedExecutionId: string
  failedWorkflowId: string
  failedWorkflowName?: string | null
  failedNodeId?: string | null
  errorMessage?: string | null
  failedAt?: string | null
}): Promise<number> {
  const { data: failedRow, error: failedError } = await supabaseAdmin
    .from(TABLES.executions)
    .select('triggered_by')
    .eq('id', input.failedExecutionId)
    .maybeSingle()
  if (failedError) throw failedError
  if (!failedRow || !mayDispatchErrorTriggers({ triggeredBy: String((failedRow as { triggered_by?: unknown }).triggered_by ?? '') })) return 0

  const { data: projects, error: projectsError } = await supabaseAdmin
    .from(TABLES.projects)
    .select('id')
    .eq('org_id', input.orgId)
    .limit(MAX_ORG_WORKFLOWS)
  if (projectsError) throw projectsError
  const projectIds = (projects ?? []).map(p => String((p as { id: unknown }).id))
  if (projectIds.length === 0) return 0

  const { data: workflows, error: workflowsError } = await supabaseAdmin
    .from(TABLES.workflows)
    .select('id, project_id, name, is_active, definition, published_definition, published_version, version')
    .in('project_id', projectIds)
    .eq('is_active', true)
    .limit(MAX_ORG_WORKFLOWS)
  if (workflowsError) throw workflowsError

  let started = 0
  for (const wf of (workflows ?? []) as Array<Record<string, unknown>>) {
    const targetId = String(wf.id)
    if (targetId === input.failedWorkflowId) continue
    const definition = (wf.published_definition ?? wf.definition) as WorkflowDefinition | null
    if (!definitionHasEnabledErrorTrigger(definition) || !definition) continue
    try {
      await startExecution({
        workflowId: targetId,
        projectId: String(wf.project_id),
        triggeredBy: ERROR_TRIGGER_TRIGGERED_BY,
        // Undefined values are dropped: the trigger-data validator rejects them.
        triggerData: Object.fromEntries(Object.entries({
          failedWorkflowId: input.failedWorkflowId,
          failedWorkflowName: input.failedWorkflowName ?? undefined,
          failedExecutionId: input.failedExecutionId,
          failedNodeId: input.failedNodeId ?? undefined,
          error: input.errorMessage ? { message: input.errorMessage } : undefined,
          // Taken from the failed run, never from the clock: a retry must produce the same request hash.
          timestamp: input.failedAt ?? undefined,
        }).filter(([, value]) => value !== undefined)),
        workflowDefinition: definition,
        workflowVersion: Number(wf.published_version ?? (wf.version || 1)),
        background: true,
        requireActive: true,
        triggerIdempotencyKey: idempotencyKeyFor(input.failedExecutionId, targetId),
      })
        started += 1
    } catch (error) {
      // One target's failure must not stop the others from receiving this failure.
      logger.error({ failedExecutionId: input.failedExecutionId, targetWorkflowId: targetId, error }, 'Error trigger dispatch failed for one workflow')
    }
  }
  if (started > 0) logger.info({ failedExecutionId: input.failedExecutionId, started }, 'Error triggers dispatched')
  return started
}
