/**
 * Rules for resuming a failed run from its checkpoints.
 *
 * A resume starts a NEW run that keeps every step that already succeeded (or
 * was skipped) and continues at the failed step. Two things keep that safe:
 *
 *  1. If any step's outcome is unknown (the provider may or may not have acted),
 *     nothing is resumed until it is reconciled.
 *  2. The new run may use the workflow as it is saved NOW, so a fix to the failed
 *     step takes effect, but only if every step that already ran is unchanged.
 *     Otherwise carried results would not match the steps that produced them, or a
 *     changed step would have to run again and repeat its side effect.
 *
 * Pure functions.
 */

import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'
import { isSafeNodeToReplay, type PriorNodeExecution } from './execution-retry-policy'

export interface PriorStepRow {
  node_id?: unknown
  node_type?: unknown
  input?: unknown
  status?: unknown
  error?: unknown
}

const UNKNOWN_OUTCOME_CODES = new Set(['EXECUTION_OUTCOME_UNKNOWN', 'PROVIDER_OUTCOME_UNKNOWN', 'WORKER_CRASH_DURING_NODE'])

/** A step whose outcome is not known. Resuming past it could repeat something that already happened. */
export function findUnknownOutcomeStep(rows: readonly PriorStepRow[]): PriorStepRow | undefined {
  return rows.find(row => {
    if (row.status === 'success' || row.status === 'skipped') return false
    const error = row.error && typeof row.error === 'object' ? row.error as Record<string, unknown> : {}
    if (UNKNOWN_OUTCOME_CODES.has(String(error.code)) || error.outcome === 'unknown') return true
    // A timeout/transport failure can happen after a provider accepted a write.
    // Treat it as ambiguous unless the persisted node type + input prove that
    // replay is side-effect-free or explicitly read-only.
    if (error.code === 'TIMEOUT' || error.code === 'EXECUTION_ERROR') {
      return !isSafeNodeToReplay({
        node_type: row.node_type,
        input: row.input,
      } as PriorNodeExecution)
    }
    return false
  })
}

/** Ids of steps whose result will be carried into the resumed run. */
/** All nodes reachable from a replay start, including the selected node. O(V + E). */
export function downstreamNodeIds(definition: WorkflowDefinition, nodeId: string): string[] {
  const outgoing = new Map<string, string[]>()
  for (const edge of definition.edges) {
    const list = outgoing.get(edge.source) ?? []
    list.push(edge.target)
    outgoing.set(edge.source, list)
  }
  const seen = new Set<string>([nodeId])
  const queue = [nodeId]
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    for (const target of outgoing.get(queue[cursor]) ?? []) {
      if (seen.has(target)) continue
      seen.add(target)
      queue.push(target)
    }
  }
  return [...seen]
}

/** Returns a confirmed-success node that would be re-executed rather than carried upstream. */
export function findReconciledSuccessInReplayRange(
  definition: WorkflowDefinition,
  fromNodeId: string,
  reconciledSucceededNodeIds: readonly string[],
): string | undefined {
  const feeders = new Map<string, string[]>()
  for (const edge of definition.edges) {
    const list = feeders.get(edge.target) ?? []
    list.push(edge.source)
    feeders.set(edge.target, list)
  }
  const upstream = new Set<string>()
  const visited = new Set<string>([fromNodeId])
  const queue = [fromNodeId]
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    for (const source of feeders.get(queue[cursor]) ?? []) {
      if (visited.has(source)) continue
      visited.add(source)
      upstream.add(source)
      queue.push(source)
    }
  }
  return reconciledSucceededNodeIds.find(nodeId => !upstream.has(nodeId))
}

export function carriedStepIds(rows: readonly PriorStepRow[]): string[] {
  const ids = new Set<string>()
  for (const row of rows) if ((row.status === 'success' || row.status === 'skipped') && typeof row.node_id === 'string') ids.add(row.node_id)
  return [...ids]
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** What decides a step's result: its type and settings. Label, position and pinned samples do not. */
function behaviour(node: WorkflowNode): string {
  const { label: _label, pinned: _pinned, pinnedOutput: _pinnedOutput, ...settings } = (node.data ?? {}) as Record<string, unknown>
  void _label; void _pinned; void _pinnedOutput
  return stable({ type: node.type, settings })
}

function incoming(definition: WorkflowDefinition, nodeId: string): string {
  return stable(definition.edges.filter(edge => edge.target === nodeId).map(edge => [edge.source, edge.sourceHandle ?? null, edge.targetHandle ?? null]).sort())
}

/** Carried steps that were removed or changed in the current workflow. Empty means the resume is consistent. */
export function findChangedCarriedSteps(before: WorkflowDefinition, after: WorkflowDefinition, carried: readonly string[]): string[] {
  const changed: string[] = []
  for (const id of carried) {
    const was = before.nodes.find(node => node.id === id)
    const now = after.nodes.find(node => node.id === id)
    // Every carried checkpoint must be attributable to a node in the source
    // snapshot. A missing source node means the checkpoint and snapshot have
    // diverged; accepting it could reuse output from an unrelated/stale node
    // that happens to share an ID in the current definition.
    if (!was) {
      changed.push(now ? String(now.data?.label ?? now.type) : id)
      continue
    }
    if (!now || behaviour(was) !== behaviour(now) || incoming(before, id) !== incoming(after, id)) changed.push(String(was.data?.label ?? was.type))
  }
  return changed
}
