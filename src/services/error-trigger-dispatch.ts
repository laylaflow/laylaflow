// Persisted native error-trigger ingress. Workflow discovery and execution are
// handled by the same leased delivery worker used for WhatsApp.
import { supabaseAdmin, TABLES } from '@/lib/db'
import { sanitizeErrorMessage } from '@/lib/redaction'
import { persistWorkflowTriggerEvent, hasErrorTrigger } from './workflow-trigger-delivery'

export const ERROR_TRIGGER_TRIGGERED_BY = 'error'
export function mayDispatchErrorTriggers(failedRun: { triggeredBy?: string | null }): boolean {
  return failedRun.triggeredBy !== ERROR_TRIGGER_TRIGGERED_BY
}
export function idempotencyKeyFor(failedExecutionId: string, targetWorkflowId: string): string {
  return `error:${failedExecutionId}:${targetWorkflowId}`
}
export const definitionHasEnabledErrorTrigger = hasErrorTrigger

export async function dispatchErrorTriggers(input: {
  orgId: string
  failedExecutionId: string
  failedWorkflowId: string
  failedWorkflowName?: string | null
  failedNodeId?: string | null
  errorMessage?: string | null
  failedAt?: string | null
}): Promise<number> {
  const { data: failedRow, error } = await supabaseAdmin.from(TABLES.executions)
    .select('triggered_by').eq('id', input.failedExecutionId).maybeSingle()
  if (error) throw error
  if (!failedRow || !mayDispatchErrorTriggers({ triggeredBy: String((failedRow as { triggered_by?: unknown }).triggered_by ?? '') })) return 0
  const triggerData = Object.fromEntries(Object.entries({
    failedWorkflowId: input.failedWorkflowId,
    failedWorkflowName: input.failedWorkflowName ?? undefined,
    failedExecutionId: input.failedExecutionId,
    failedNodeId: input.failedNodeId ?? undefined,
    error: input.errorMessage ? { message: sanitizeErrorMessage(input.errorMessage) } : undefined,
    timestamp: input.failedAt ?? undefined,
  }).filter(([, value]) => value !== undefined))
  await persistWorkflowTriggerEvent({
    eventType: 'execution.error',
    sourceEventId: input.failedExecutionId,
    orgId: input.orgId,
    payload: { failedWorkflowId: input.failedWorkflowId, triggerData },
  })
  return 1
}

