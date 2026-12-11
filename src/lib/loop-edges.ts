/**
 * Controlled revision loops — backward edges from a decision port.
 *
 * A workflow can now loop a rejection (or an explicit retry request) back to
 * an earlier step, so a reviewer can send a draft back for revisions instead
 * of ending the run. Two invariants keep this safe:
 *
 * 1. Only edges that leave a node through a dedicated loop handle
 *    (`rejected` on a Human Approval step, or `retry` on any step that asks
 *    for one more pass) may travel backwards. Every other cycle stays a
 *    hard validation error, exactly as before.
 * 2. Every loop carries a per-node iteration counter capped by the source
 *    node's `maxIterations` setting (default 3, hard-clamped 1–20, matching
 *    the agent iteration-limit conventions). Once the cap is reached the
 *    loop edge stops activating and the run settles.
 *
 * Pure logic only: no React, no database. The DAG validator, the execution
 * engine and the canvas connection rules all share this module so the
 * runtime and the editor can never disagree about what a loop edge is.
 */

import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'

/** Handles whose edges may travel backwards (loop edges). */
export const LOOP_SOURCE_HANDLES = ['rejected', 'retry'] as const
export type LoopSourceHandle = typeof LOOP_SOURCE_HANDLES[number]

/** The handle a Human Approval step exposes for "send it back". */
export const REJECTED_HANDLE = 'rejected'
/** The handle any step may expose to ask for one more pass. */
export const RETRY_HANDLE = 'retry'

/** Default revision cap, matching the agent iteration-limit default. */
export const DEFAULT_LOOP_MAX_ITERATIONS = 3
export const MIN_LOOP_MAX_ITERATIONS = 1
export const MAX_LOOP_MAX_ITERATIONS = 20

/** Engine-reserved context key holding the per-node loop counters. */
export const LOOP_ITERATION_CONTEXT_KEY = '__laylaflow_loops'

export function isLoopSourceHandle(handle: string | null | undefined): handle is LoopSourceHandle {
  return handle === REJECTED_HANDLE || handle === RETRY_HANDLE
}

/** Read the loop cap from node data, clamped to the safe range. */
export function readLoopMaxIterations(data: Record<string, unknown> | undefined | null): number {
  const raw = Number(data?.maxIterations)
  if (!Number.isFinite(raw)) return DEFAULT_LOOP_MAX_ITERATIONS
  return Math.min(MAX_LOOP_MAX_ITERATIONS, Math.max(MIN_LOOP_MAX_ITERATIONS, Math.trunc(raw)))
}

/**
 * Whether a loop edge may re-open its target given the node's iteration
 * counter and cap. `iteration` is the number of re-openings already consumed
 * (as persisted by the resolver RPC / retry activation); the counter may
 * still be AT the cap, so the boundary is inclusive.
 */
export function loopReopenAllowed(iteration: number, maxIterations: number): boolean {
  return iteration <= maxIterations
}

/**
 * Why a node cannot have a `rejected` loop port: only a Human Approval step
 * produces a reviewer decision. Returns null when the port is allowed.
 */
export function rejectedPortBlockReason(nodeType: string): string | null {
  return nodeType === 'human_approval' ? null : 'Only a Human Approval step has a rejected output.'
}

export interface ApprovalDecisionPayload {
  decision: 'approved' | 'rejected' | 'needs_review'
  feedback: string
  iteration: number
}

/**
 * Which branch an approval node's stored output selected. The resolver RPC
 * persists `{ status, response: { decision, feedback, iteration } }`; the
 * status key is authoritative, the decision field is the fallback for
 * records written before it existed.
 */
export function approvalBranchFromOutput(
  output: Record<string, unknown> | null | undefined,
): 'approved' | 'rejected' | 'needs_review' | null {
  if (!output || typeof output !== 'object') return null
  const status = String(output.status ?? '')
  if (status === 'approved' || status === 'rejected' || status === 'needs_review') return status
  const response = output.response
  const decision = response && typeof response === 'object' ? String((response as Record<string, unknown>).decision ?? '') : ''
  if (decision === 'approved' || decision === 'rejected' || decision === 'needs_review') return decision
  return null
}

/** The reviewer feedback carried in an approval node's output ("" when none). */
export function readApprovalFeedback(output: Record<string, unknown> | null | undefined): string {
  const response = output?.response
  if (!response || typeof response !== 'object') return ''
  return String((response as Record<string, unknown>).feedback ?? '')
}

/** The revision number carried in an approval node's output (0 when unset). */
export function readApprovalIteration(output: Record<string, unknown> | null | undefined): number {
  const response = output?.response
  if (!response || typeof response !== 'object') return 0
  const raw = Number((response as Record<string, unknown>).iteration)
  return Number.isSafeInteger(raw) && raw >= 0 ? raw : 0
}

/** How many times a node's loop has already re-opened, from the run context. */
export function readLoopIteration(context: Record<string, unknown> | null | undefined, nodeId: string): number {
  const counters = context?.[LOOP_ITERATION_CONTEXT_KEY]
  if (!counters || typeof counters !== 'object' || Array.isArray(counters)) return 0
  const raw = Number((counters as Record<string, unknown>)[nodeId])
  return Number.isSafeInteger(raw) && raw > 0 ? raw : 0
}

/** Copy of the context with the node's loop counter advanced to `iteration`. */
export function withLoopIteration(
  context: Record<string, unknown>,
  nodeId: string,
  iteration: number,
): Record<string, unknown> {
  const counters = (context[LOOP_ITERATION_CONTEXT_KEY] && typeof context[LOOP_ITERATION_CONTEXT_KEY] === 'object' && !Array.isArray(context[LOOP_ITERATION_CONTEXT_KEY])
    ? context[LOOP_ITERATION_CONTEXT_KEY]
    : {}) as Record<string, unknown>
  return {
    ...context,
    [LOOP_ITERATION_CONTEXT_KEY]: { ...counters, [nodeId]: iteration },
  }
}

/**
 * Whether a loop edge leaving `nodeType` through `handle` should activate
 * given the node's stored run output. Rejection loops need an approval
 * decision; retry loops need the step to have asked for another pass.
 */
export function loopEdgeIsActive(
  handle: LoopSourceHandle,
  nodeType: string,
  output: Record<string, unknown> | null | undefined,
): boolean {
  if (handle === REJECTED_HANDLE) {
    return nodeType === 'human_approval' && approvalBranchFromOutput(output) === 'rejected'
  }
  return Boolean(output && typeof output === 'object' && output.retryRequested === true)
}

export interface LoopReopenPlan {
  /**
   * Nodes to re-open, loop target first, then its downstream closure in
   * breadth order. Every one of them is cleared from the resolved set so the
   * walker re-executes it.
   */
  reopen: string[]
  /**
   * remainingPredecessors patch per re-opened node: the number of its
   * incoming edges whose source is itself re-opened (and will therefore
   * propagate again). Edges from already-settled upstream nodes are
   * pre-counted as satisfied.
   */
  remainingPredecessors: Record<string, number>
  /**
   * activePredecessors patch per re-opened node: the number of incoming
   * edges from settled upstream nodes, which count as live inputs for the
   * fan-in gate.
   */
  activePredecessors: Record<string, number>
}

/**
 * Compute what re-running a loop target means for a Kahn-style walker.
 *
 * Re-opening a node means re-running it AND everything downstream of it that
 * already ran (the revision flows through the same forward path again), so
 * the plan clears the reachable closure and rebuilds each node's predecessor
 * counts from the post-clear state: an incoming edge counts as remaining
 * exactly when its source is inside the closure, and as an active input
 * exactly when its source settled outside the closure.
 *
 * Pure function. Returns null when there is nothing to re-open (the target
 * was never resolved, or it is unknown).
 */
export function computeLoopReopen(
  loopTargetId: string,
  nodes: readonly Pick<WorkflowNode, 'id'>[],
  edges: WorkflowDefinition['edges'],
  resolved: ReadonlySet<string>,
): LoopReopenPlan | null {
  const known = new Set(nodes.map(node => node.id))
  if (!known.has(loopTargetId)) return null
  if (!resolved.has(loopTargetId)) return null

  // Downstream closure of the target, breadth-first, target first.
  const adjacency = new Map<string, string[]>()
  for (const edge of edges) {
    if (!known.has(edge.source) || !known.has(edge.target) || edge.source === edge.target) continue
    const list = adjacency.get(edge.source)
    if (list) list.push(edge.target)
    else adjacency.set(edge.source, [edge.target])
  }
  const closure: string[] = [loopTargetId]
  const inClosure = new Set<string>([loopTargetId])
  let head = 0
  while (head < closure.length) {
    const current = closure[head++]
    for (const next of adjacency.get(current) ?? []) {
      if (inClosure.has(next)) continue
      inClosure.add(next)
      closure.push(next)
    }
  }

  const remainingPredecessors: Record<string, number> = {}
  const activePredecessors: Record<string, number> = {}
  for (const nodeId of closure) {
    let remaining = 0
    let active = 0
    for (const edge of edges) {
      if (edge.target !== nodeId || !known.has(edge.source)) continue
      if (inClosure.has(edge.source)) remaining += 1
      else if (resolved.has(edge.source)) active += 1
    }
    remainingPredecessors[nodeId] = remaining
    activePredecessors[nodeId] = active
  }

  return { reopen: closure, remainingPredecessors, activePredecessors }
}
