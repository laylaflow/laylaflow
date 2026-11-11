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
 * How many times the engine retries this node before failing the run. The
 * engine reads `maxRetries` (or `max_retries`), defaults to 3 and caps at 3
 * (execution-engine.ts), and retries only errors a node marks retryable.
 */
export function effectiveRetries(data: Record<string, unknown> | undefined): number {
  const configured = Number(data?.maxRetries ?? data?.max_retries ?? 3)
  return Number.isFinite(configured) ? Math.max(0, Math.min(3, Math.trunc(configured))) : 0
}

/** 'retry' only applies to a failed node: it is retried before the run fails. */
export type BlastResilience = 'none' | 'retry'

export interface BlastNodeInfo {
  /** Directly selected as failed. */
  failed: boolean
  /** In the downstream transitive closure of a failed node. */
  impacted: boolean
  /** This node can absorb the failure (retry / compensation / approval gate). */
  resilience: BlastResilience
  /** For a failed node: retries attempted before the run fails. */
  retries: number
}

export interface BlastRadiusState {
  /** Nodes the user has marked as simulated-failed. */
  failedNodeIds: Set<string>
  /** Failed nodes plus every node that would not run because of them. */
  impactedNodeIds: Set<string>
  active: boolean
  toggleNode: (nodeId: string, definition: WorkflowDefinition) => void
  /** Recompute against an edited definition; drops failed nodes that no longer exist. */
  refresh: (definition: WorkflowDefinition) => void
  clear: () => void
  infoFor: (nodeId: string) => BlastNodeInfo
}

/**
 * Everything downstream of the failed nodes. The engine stops the whole run on
 * the first node failure (after that node's own retries), and nothing absorbs
 * it: not a retry setting on a later node and not a human approval, which is
 * only reached if everything before it succeeded. So the impacted set is the
 * plain forward closure.
 */
export function computeImpacted(definition: WorkflowDefinition, failedIds: Set<string>): Set<string> {
  const outgoing = new Map<string, string[]>()
  for (const edge of definition.edges) {
    const list = outgoing.get(edge.source) ?? []
    list.push(edge.target)
    outgoing.set(edge.source, list)
  }
  const impacted = new Set<string>(failedIds)
  const queue = [...failedIds]
  while (queue.length > 0) {
    for (const target of outgoing.get(queue.shift()!) ?? []) {
      if (impacted.has(target)) continue
      impacted.add(target)
      queue.push(target)
    }
  }
  return impacted
}

const EMPTY = new Set<string>()

export const useBlastRadiusStore = create<BlastRadiusState & { retriesById: Record<string, number> }>((set, get) => {
  const apply = (failed: Set<string>, definition: WorkflowDefinition) => {
    if (failed.size === 0) {
      set({ failedNodeIds: new Set(EMPTY), impactedNodeIds: new Set(EMPTY), retriesById: {}, active: false })
      return
    }
    const retriesById: Record<string, number> = {}
    for (const node of definition.nodes) if (failed.has(node.id)) retriesById[node.id] = effectiveRetries(node.data)
    set({ failedNodeIds: failed, impactedNodeIds: computeImpacted(definition, failed), retriesById, active: true })
  }
  return {
    failedNodeIds: new Set(EMPTY),
    impactedNodeIds: new Set(EMPTY),
    retriesById: {},
    active: false,
    toggleNode: (nodeId, definition) => {
      const next = new Set(get().failedNodeIds)
      if (next.has(nodeId)) next.delete(nodeId)
      else next.add(nodeId)
      apply(next, definition)
    },
    refresh: definition => {
      const state = get()
      if (!state.active) return
      const ids = new Set(definition.nodes.map(node => node.id))
      apply(new Set([...state.failedNodeIds].filter(id => ids.has(id))), definition)
    },
    clear: () => set({ failedNodeIds: new Set(EMPTY), impactedNodeIds: new Set(EMPTY), retriesById: {}, active: false }),
    infoFor: nodeId => {
      const state = get()
      if (!state.active) return { failed: false, impacted: false, resilience: 'none' as BlastResilience, retries: 0 }
      const retries = state.retriesById[nodeId] ?? 0
      return {
        failed: state.failedNodeIds.has(nodeId),
        impacted: state.impactedNodeIds.has(nodeId),
        resilience: retries > 0 ? 'retry' : 'none',
        retries,
      }
    },
  }
})
