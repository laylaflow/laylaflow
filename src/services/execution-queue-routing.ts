import { VARIABLE_OVERRIDES_MARKER } from '@/lib/workflow-variable-overrides'

export const SUBWORKFLOW_MAX_DEPTH = 3

export const SUBWORKFLOW_QUEUE_NAMES = [
  'sub-workflows-1',
  'sub-workflows-2',
  'sub-workflows-3',
] as const

/**
 * Child executions must not share a worker lane with the parent that awaits
 * them. Each nesting depth has its own queue so a lane can wait only on work
 * scheduled in a deeper lane. This keeps bounded nested workflows from
 * exhausting the workers required to execute their children.
 */
export function executionQueueFor(
  triggeredBy: string,
  triggerData: Record<string, unknown>,
): string {
  if (triggeredBy !== 'sub_workflow') return 'executions'
  const rawDepth = triggerData.__laylaflow_subflow_depth
  const depth = rawDepth === undefined ? 1 : rawDepth
  if (typeof depth !== 'number' || !Number.isSafeInteger(depth) || depth < 1 || depth > SUBWORKFLOW_MAX_DEPTH) {
    throw new Error('Invalid internal sub-workflow nesting depth')
  }
  return SUBWORKFLOW_QUEUE_NAMES[depth - 1]
}


/**
 * The nesting marker is an internal execution-control field, never caller
 * input. External triggers cannot choose their own depth. Child executions
 * must carry a valid depth; legacy child payloads without one start at depth 1
 * so recovery cannot accidentally reset the nesting guard to zero.
 */
export function normalizeExecutionTriggerData(
  triggeredBy: string,
  triggerData: Record<string, unknown>,
): Record<string, unknown> {
  const normalized = { ...triggerData }
  // Per-run variable overrides are set only by the server from a validated request (see startExecution).
  delete normalized[VARIABLE_OVERRIDES_MARKER]
  // Jarvis ingress is an internal trust boundary. Public API, webhook,
  // schedule and event callers cannot make a client-supplied flag trusted.
  if (triggeredBy !== 'jarvis') {
    delete normalized.jarvisIngressVerified
  } else if (normalized.jarvisIngressVerified !== true) {
    throw new Error('LayPilot execution requires verified ingress')
  }
  // The cheaper-model test marker is set by the execute route for an interactive manual run; no other trigger may carry it.
  if (triggeredBy !== 'manual') delete normalized.__laylaflow_test_models
  if (triggeredBy !== 'sub_workflow') {
    delete normalized.__laylaflow_subflow_depth
    return normalized
  }

  const rawDepth = normalized.__laylaflow_subflow_depth
  const depth = rawDepth === undefined ? 1 : rawDepth
  if (typeof depth !== 'number' || !Number.isSafeInteger(depth) || depth < 1 || depth > SUBWORKFLOW_MAX_DEPTH) {
    throw new Error('Invalid internal sub-workflow nesting depth')
  }
  normalized.__laylaflow_subflow_depth = depth
  return normalized
}
