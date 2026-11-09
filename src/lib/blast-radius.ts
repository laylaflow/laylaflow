/**
 * Failure simulator / blast radius — canvas overlay state.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: none of them let you ask "what happens if this node fails?" without
 * actually triggering a run. FlowPilot lets you pick a node, mark it as
 * simulated-failed, and the canvas highlights every downstream node that
 * will be affected — accounting for nodes with retry/compensation that can
 * absorb the failure locally.
 *
 * State lives in a small dedicated Zustand store so the main app store does
 * not need to learn about a concept that only the canvas cares about. The
 * shape is intentionally tiny: a Set of failed node ids and a Set of impacted
 * node ids, plus the action to recompute the impacted set when the user
 * toggles a node.
 */

import { create } from 'zustand'
import type { WorkflowDefinition, WorkflowEdge } from '@/lib/types'

/**
 * Inspect a node's data for retry or compensation signals. A node that
 * retries is treated as *partially* absorbing the failure: it still appears
 * in the impacted set, but it is marked as `resilient` so the UI can show a
 * distinct badge rather than a raw failure chip.
 *
 * Detection rules:
 * - `human_approval` nodes absorb upstream failures by gating the branch
 *   until a human decides, so downstream nodes do not auto-execute.
 * - Any node with a positive integer `maxRetries` in its data is treated as
 *   retry-resilient. FlowPilot's execution engine already supports
 *   per-node retry; this surfaces that config on the canvas.
 */
function nodeResilience(nodeType: string, data: Record<string, unknown> | undefined): 'none' | 'retry' | 'compensation' {
  if (nodeType === 'human_approval') return 'compensation'
  if (data && typeof data === 'object') {
    const maxRetries = data.maxRetries
    if (typeof maxRetries === 'number' && Number.isFinite(maxRetries) && maxRetries > 0) return 'retry'
  }
  return 'none'
}

export type BlastResilience = 'none' | 'retry' | 'compensation'

export interface BlastNodeInfo {
  /** Directly selected as failed. */
  failed: boolean
  /** In the downstream transitive closure of a failed node. */
  impacted: boolean
  /** This node can absorb the failure (retry / compensation / approval gate). */
  resilience: BlastResilience
}

export interface BlastRadiusState {
  /** Set of node ids the user has marked as simulated-failed. */
  failedNodeIds: Set<string>
  /** Computed downstream closure, including the failed ids themselves. */
  impactedNodeIds: Set<string>
  /** True while the overlay is active. Cleared on toggle-off. */
  active: boolean
  toggleNode: (nodeId: string, definition: WorkflowDefinition) => void
  clear: () => void
  /** Look up the per-node info for the active overlay. */
  infoFor: (nodeId: string) => BlastNodeInfo
}

/**
 * Compute the downstream transitive closure from a set of failed node ids,
 * walking edges forward. Stops at nodes that absorb the failure (human
 * approval) so the user can see where a real workflow would pause.
 */
function computeImpacted(definition: WorkflowDefinition, failedIds: Set<string>): {
  impacted: Set<string>
  /** Nodes that fully absorb the failure and stop propagation (human_approval). */
  compensating: Set<string>
  /** Nodes that retry — still impacted, still propagate, but flagged resilient. */
  retrying: Set<string>
} {
  const impacted = new Set<string>(failedIds)
  const compensating = new Set<string>()
  const retrying = new Set<string>()
  // BFS forward over edges.
  const queue: string[] = [...failedIds]
  // Pre-index edges by source for O(degree) traversal.
  const outgoingBySource = new Map<string, WorkflowEdge[]>()
  for (const edge of definition.edges) {
    const list = outgoingBySource.get(edge.source) ?? []
    list.push(edge)
    outgoingBySource.set(edge.source, list)
  }
  // Track visited to avoid infinite loops on cycles (defensive; DAG validator
  // already rejects cycles before this runs in practice).
  const visited = new Set<string>(failedIds)
  while (queue.length > 0) {
    const current = queue.shift()!
    const edges = outgoingBySource.get(current) ?? []
    for (const edge of edges) {
      if (visited.has(edge.target)) continue
      visited.add(edge.target)
      impacted.add(edge.target)
      // A node with retry/compensation absorbs the failure: still marked as
      // impacted, but recorded as resilient. `compensation` (human_approval)
      // also stops propagation; `retry` does not (it may still fail through).
      const targetNode = definition.nodes.find(n => n.id === edge.target)
      const resilience = targetNode ? nodeResilience(targetNode.type, targetNode.data) : 'none'
      if (resilience === 'retry') retrying.add(edge.target)
      if (resilience === 'compensation') {
        compensating.add(edge.target)
        continue
      }
      queue.push(edge.target)
    }
  }
  return { impacted, compensating, retrying }
}

export const useBlastRadiusStore = create<BlastRadiusState>((set, get) => ({
  failedNodeIds: new Set<string>(),
  impactedNodeIds: new Set<string>(),
  active: false,
  toggleNode: (nodeId, definition) => {
    const next = new Set(get().failedNodeIds)
    if (next.has(nodeId)) next.delete(nodeId)
    else next.add(nodeId)
    if (next.size === 0) {
      set({ failedNodeIds: new Set<string>(), impactedNodeIds: new Set<string>(), active: false })
      return
    }
    const { impacted, compensating, retrying } = computeImpacted(definition, next)
    // Stash resilience as side-channels on the set so infoFor can read them
    // without changing the public type. Closure variables only.
    set({
      failedNodeIds: next,
      impactedNodeIds: impacted,
      active: true,
      ...({ _compensating: compensating, _retrying: retrying } as Record<string, unknown>),
    })
  },
  clear: () => set({ failedNodeIds: new Set<string>(), impactedNodeIds: new Set<string>(), active: false }),
  infoFor: (nodeId) => {
    const state = get()
    if (!state.active) return { failed: false, impacted: false, resilience: 'none' as BlastResilience }
    const compensating = ((state as unknown as Record<string, unknown>)._compensating as Set<string> | undefined) ?? new Set<string>()
    const retrying = ((state as unknown as Record<string, unknown>)._retrying as Set<string> | undefined) ?? new Set<string>()
    const resilience: BlastResilience = compensating.has(nodeId)
      ? 'compensation'
      : retrying.has(nodeId)
        ? 'retry'
        : 'none'
    return {
      failed: state.failedNodeIds.has(nodeId),
      impacted: state.impactedNodeIds.has(nodeId),
      resilience,
    }
  },
}))
