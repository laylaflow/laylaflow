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
  const rawDepth = triggerData.__flowpilot_subflow_depth
  const depth = Number.isSafeInteger(rawDepth) ? Number(rawDepth) : 1
  const boundedDepth = Math.max(1, Math.min(SUBWORKFLOW_MAX_DEPTH, depth))
  return SUBWORKFLOW_QUEUE_NAMES[boundedDepth - 1]
}
