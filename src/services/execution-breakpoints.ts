/**
 * Execution breakpoints — pause workflow execution at a specific node.
 *
 * Closes the audit's P1 "Advanced Execution Studio" gap: add
 * execution breakpoints so users can pause at a specific node,
 * inspect the state, and then continue.
 *
 * Breakpoints are stored in the workflow definition's node data:
 *   data.breakpoint = true
 *
 * When the engine encounters a node with breakpoint=true, it sets
 * the execution status to 'waiting' and records the node as 'waiting'
 * (wait_kind 'breakpoint'). The user can then:
 *   1. Inspect the inputs and state at that point
 *   2. Continue execution (POST /executions/{id}/continue)
 *   3. Modify the node and continue
 *
 * This is a debugging feature — breakpoints are NOT persisted to the
 * saved workflow definition; they live in the execution's snapshot
 * only. The publish gate strips breakpoints before saving.
 */

import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'

/**
 * The trigger-data marker that marks a run as a debug run. Only debug runs
 * pause at breakpoints: the manual Run from the app is a test run against the
 * draft, so it carries the marker; API-token runs, webhooks, schedules and
 * events are production runs and never pause. Like the other __laylaflow_*
 * markers, a caller can never supply it through trigger data.
 */
export const DEBUG_RUN_MARKER = '__laylaflow_debug'

/**
 * Check if a node has a breakpoint set. Pure function.
 */
export function hasBreakpoint(node: Pick<WorkflowNode, 'data'>): boolean {
  return node.data?.breakpoint === true
}

/**
 * Toggle a breakpoint on a node. Returns the updated node data.
 * Pure function — does not mutate the input.
 */
export function toggleBreakpoint(data: Record<string, unknown>): Record<string, unknown> {
  const has = data.breakpoint === true
  if (has) {
    const { breakpoint: _bp, ...rest } = data
    void _bp
    return rest
  }
  return { ...data, breakpoint: true }
}

/**
 * Get all node IDs with breakpoints in a workflow definition.
 * Pure function.
 */
export function getBreakpointNodeIds(definition: WorkflowDefinition): string[] {
  return definition.nodes
    .filter(node => hasBreakpoint(node))
    .map(node => node.id)
}

/**
 * Strip all breakpoints from a workflow definition. Used by the
 * publish gate to ensure breakpoints never reach the saved workflow.
 * Pure function — does not mutate the input.
 */
export function stripBreakpoints(definition: WorkflowDefinition): WorkflowDefinition {
  const hasAny = definition.nodes.some(node => hasBreakpoint(node))
  if (!hasAny) return definition
  return {
    ...definition,
    nodes: definition.nodes.map(node => {
      if (!hasBreakpoint(node)) return node
      const { breakpoint: _bp, ...rest } = node.data
      void _bp
      return { ...node, data: rest }
    }),
  }
}

/**
 * Check if the execution engine should pause at a given node.
 * Returns true if the node has a breakpoint AND the execution is
 * running in debug mode (triggerData[DEBUG_RUN_MARKER] = true).
 *
 * In production (no debug flag), breakpoints are ignored — the
 * execution runs straight through. This prevents a saved breakpoint
 * from accidentally pausing a production run.
 */
export function shouldPauseAtBreakpoint(
  node: Pick<WorkflowNode, 'id' | 'data'>,
  triggerData: Record<string, unknown>,
): boolean {
  if (!hasBreakpoint(node)) return false
  // Only pause in debug mode — production runs skip breakpoints.
  return triggerData[DEBUG_RUN_MARKER] === true
}
