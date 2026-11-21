/**
 * Workflow cost estimate — pure aggregator.
 *
 * Differentiator vs Zapier / Make / n8n / Workato / Tray / ActivePieces /
 * Retool: Zapier's "Tasks" pricing is famously unpredictable. None of
 * the 7 competitors show a per-run cost total on the editor before you
 * save. LaylaFlow already shows per-node AI cost chips (Commit ed24d82);
 * this module sums them into a single "$/run: $X.XXXX" total so users
 * see the worst-case cost of running the whole workflow at a glance.
 *
 * Strictly additive: a new file. No existing code is modified. Pure
 * function: takes a workflow definition, returns the total + a
 * per-node breakdown. The widget component renders the total as a
 * floating chip on the canvas toolbar.
 *
 * Reuses estimateAiNodeCost + aiNodeCostFromData from Commit 2's
 * src/lib/canvas-cost.ts — no duplication of the catalog or the math.
 */

import { foldAttachments } from './sub-nodes'
import type { WorkflowDefinition } from '@/lib/types'
import { estimateAiNodeCost, aiNodeCostFromData, formatUsd, type AiNodeCostResult } from '@/lib/canvas-cost'

export interface WorkflowCostBreakdown {
  /** Per-node cost entries, only for AI nodes (skips non-AI nodes). */
  nodes: Array<{
    nodeId: string
    label: string
    type: string
    result: AiNodeCostResult
  }>
  /** Sum of all priced nodes' maxCostUsd. null when any AI node is unpriced. */
  totalUsd: number | null
  /** True when at least one AI node was unpriced (model not in catalog). */
  hasUnpriced: boolean
  /** True when at least one AI node was incomplete (config missing). */
  hasIncomplete: boolean
  /** Total count of AI nodes in the workflow. */
  aiNodeCount: number
  /** Display string for the total chip, e.g. "$0.012" or "—" or "partial". */
  displayTotal: string
  /** Display string for the badge sub-label, e.g. "3 AI nodes · 1 unpriced". */
  displayDetail: string
}

/** The set of node types we treat as AI nodes for cost purposes. Matches
 *  the `isAiNode` check in custom-nodes.tsx (Commit 2). */
const AI_NODE_TYPES = new Set(['ai_agent', 'openai_completion', 'rag_query'])

/**
 * Compute the per-run cost estimate for an entire workflow. Pure
 * function — does not mutate the input.
 *
 * Walks every node, filters to AI nodes, computes each one's worst-case
 * USD cost using the same logic as the per-node chip (Commit ed24d82),
 * and sums them. Returns null for `totalUsd` when any AI node is
 * unpriced or incomplete, so the widget shows "—" instead of
 * inventing a number.
 */
export function computeWorkflowCostEstimate(stored: WorkflowDefinition): WorkflowCostBreakdown {
  // The model a step really uses may come from a Chat Model plugged into it.
  const definition = foldAttachments(stored)
  const nodes: WorkflowCostBreakdown['nodes'] = []
  let totalUsd = 0
  let hasUnpriced = false
  let hasIncomplete = false
  let aiNodeCount = 0

  for (const node of definition.nodes) {
    if (!AI_NODE_TYPES.has(node.type)) continue
    aiNodeCount += 1
    const input = aiNodeCostFromData(node.type, node.data)
    if (!input) continue
    const result = estimateAiNodeCost(input)
    nodes.push({
      nodeId: node.id,
      label: String(node.data?.label ?? node.type),
      type: node.type,
      result,
    })
    if (result.costStatus === 'priced' && result.maxCostUsd !== null) {
      totalUsd += result.maxCostUsd
    } else if (result.costStatus === 'unpriced_model') {
      hasUnpriced = true
    } else if (result.costStatus === 'usage_incomplete') {
      hasIncomplete = true
    }
  }

  // The total is null when any AI node is unpriced or incomplete; we
  // never invent a partial number.
  const safeTotal = (hasUnpriced || hasIncomplete) ? null : totalUsd
  const displayTotal = safeTotal === null
    ? (hasUnpriced ? 'partial' : '—')
    : formatUsd(safeTotal)
  const detailParts: string[] = []
  detailParts.push(`${aiNodeCount} AI node${aiNodeCount === 1 ? '' : 's'}`)
  if (hasUnpriced) detailParts.push(`${nodes.filter(n => n.result.costStatus === 'unpriced_model').length} unpriced`)
  if (hasIncomplete) detailParts.push(`${nodes.filter(n => n.result.costStatus === 'usage_incomplete').length} unconfigured`)
  const displayDetail = detailParts.join(' · ')

  return {
    nodes,
    totalUsd: safeTotal,
    hasUnpriced,
    hasIncomplete,
    aiNodeCount,
    displayTotal,
    displayDetail,
  }
}
