/**
 * Shared building blocks for the built-in workflow templates: the template
 * type and the helpers that build nodes, edges and expressions. Contains no
 * template data, so it is safe in the browser bundle.
 */

import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from '@/lib/types'
import { isLoopSourceHandle } from '@/lib/loop-edges'

export interface WorkflowTemplate {
  /** Stable unique id. */
  id: string
  /** Human-readable name shown in the gallery. */
  name: string
  /** One-line description shown under the name. */
  description: string
  /** Category for grouping (e.g. "Sales", "DevOps", "AI"). */
  category: string
  /** The complete workflow definition inserted on click. */
  definition: WorkflowDefinition
  /** Premium templates need a Pro or Enterprise plan, except the few listed in
   *  FREE_PREMIUM_TEMPLATE_IDS (src/lib/template-plans.ts). The gate is enforced
   *  on the server, which only sends the steps after checking the plan. */
  premium?: boolean
  /**
   * Example input the template's references and expressions were written
   * against: the JSON a webhook receives, or the input a manual run is given.
   * Tests run every router and condition against it.
   */
  sampleInput?: Record<string, unknown>
}

/** Helper to build a node with sensible defaults. */
export function n(id: string, type: WorkflowNode['type'], x: number, y: number, data: Record<string, unknown> = {}): WorkflowNode {
  return { id, type, position: { x, y }, data: { label: id, ...data } }
}

/** Helper to build an edge. */
export function e(id: string, source: string, target: string, sourceHandle?: string): WorkflowEdge {
  return { id, source, target, ...(sourceHandle ? { sourceHandle } : {}) }
}

/**
 * Plugs a sub-node (Chat Model, Memory or Tool) into an AI step. A plug is an ordinary edge from the sub-node's
 * "attach" handle into the step's named port, so the sub-node is never run and is folded into the step on a run.
 */
export function plug(id: string, subNode: string, step: string, port: 'model' | 'memory' | 'tools'): WorkflowEdge {
  return { id, source: subNode, target: step, sourceHandle: 'attach', targetHandle: port }
}

/** A Chat Model sub-node. Leave `credentialId` blank so the setup dialog asks for the key. */
export function chatModel(id: string, x: number, y: number, label: string, provider: 'openai' | 'anthropic', model: string, extra: Record<string, unknown> = {}): WorkflowNode {
  return n(id, 'chat_model', x, y, { label, provider, model, credentialId: '', ...extra })
}

/** A Memory sub-node: lets the step recall the organization's saved notes. Needs agent memory switched on for the org. */
export function memoryNode(id: string, x: number, y: number, label: string, scopes: 'org' | 'project' | 'both' = 'both', limit = 5): WorkflowNode {
  return n(id, 'memory', x, y, { label, scopes, limit })
}

/** A Tool sub-node for one app. `integration` says which app, so setup can ask for the right connection. */
export function toolNode(id: string, x: number, y: number, label: string, integration: string, proposals = false): WorkflowNode {
  return n(id, 'tool', x, y, { label, integration, credentialId: '', proposals })
}

/** A Spreadsheet step that reads rows. The user connects Google Sheets and pastes their sheet link. */
export function sheetRead(id: string, x: number, y: number, label: string, range: string, maxRows = 500): WorkflowNode {
  return n(id, 'spreadsheet', x, y, { label, operation: 'read_rows', credentialId: '', spreadsheet: '', range, headerRow: true, maxRows })
}

/** A Spreadsheet step that adds one row. `values` are the cells, left to right. */
export function sheetAppend(id: string, x: number, y: number, label: string, range: string, values: string[]): WorkflowNode {
  return n(id, 'spreadsheet', x, y, { label, operation: 'append_row', credentialId: '', spreadsheet: '', range, values })
}

/**
 * Expression helpers. Templates must not hardcode a branch, so routers and
 * conditions read what an earlier step produced. Expressions are evaluated by
 * the safe evaluator (no `??`; use `||`).
 */
/** The first label that appears in the value, in the order given, else `fallback`. */
export const labelIn = (expr: string, labels: string[], fallback: string) =>
  `[${labels.map(l => `'${l}'`).join(', ')}].find(l => String(${expr}).toLowerCase().includes(l)) || '${fallback}'`
/** The label an AI step replied with. Tolerates punctuation and extra words. */
export const aiLabel = (id: string, labels: string[], fallback: string) => labelIn(`$["${id}"].response`, labels, fallback)
/** True when the AI step's reply contains the word. */
export const aiSays = (id: string, word: string) => `String($["${id}"].response).toLowerCase().includes('${word}')`
/**
 * The JSON an AI step returned, tolerating a markdown code fence. If the reply
 * is not JSON the step fails the run instead of guessing, which is the safe
 * outcome for risk and money checks.
 */
export const aiJson = (id: string) =>
  `JSON.parse(String($["${id}"].response).replaceAll('\`\`\`json', '').replaceAll('\`\`\`', '').trim())`

// ─── Runtime-truth repairs for approval branch wiring ───────────────────

/** Longest-path depth of every node over the FORWARD skeleton (loop and error lines excluded). */
function depthsFor(nodes: WorkflowNode[], edges: WorkflowDefinition['edges']): Map<string, number> {
  const depth = new Map<string, number>()
  const incoming = new Map<string, string[]>()
  for (const edge of edges) {
    if (isLoopSourceHandle(edge.sourceHandle) || edge.sourceHandle === 'error') continue
    const list = incoming.get(edge.target) || []
    list.push(edge.source)
    incoming.set(edge.target, list)
  }
  const resolve = (id: string, seen: Set<string>): number => {
    if (depth.has(id)) return depth.get(id)!
    if (seen.has(id)) return 0
    seen.add(id)
    const parents = incoming.get(id) || []
    const value = parents.length ? Math.max(...parents.map(parent => resolve(parent, seen))) + 1 : 0
    depth.set(id, value)
    return value
  }
  for (const node of nodes) resolve(node.id, new Set())
  return depth
}

/**
 * The step a declined approval sends its work back to: the deepest real work
 * step before the approval, reached over the forward skeleton (loop and error
 * lines excluded, other approvals walked past). The engine re-opens that step
 * and its downstream closure, so the work is redone with the reviewer's
 * feedback and the approval comes back — the revision loop, capped per node.
 */
export function rejectionRevisionTarget(def: WorkflowDefinition, approvalId: string): string | null {
  const depth = depthsFor(def.nodes, def.edges)
  const typeOf = new Map(def.nodes.map(node => [node.id, node.type]))
  let best: { id: string; depth: number } | null = null
  const walk = (nodeId: string, seen: Set<string>): void => {
    for (const edge of def.edges) {
      if (edge.target !== nodeId) continue
      if (isLoopSourceHandle(edge.sourceHandle) || edge.sourceHandle === 'error') continue
      if (seen.has(edge.source)) continue
      seen.add(edge.source)
      if (typeOf.get(edge.source) === 'human_approval') { walk(edge.source, seen); continue }
      const own = depth.get(edge.source) ?? 0
      if (!best || own > best.depth) best = { id: edge.source, depth: own }
      walk(edge.source, seen)
    }
  }
  walk(approvalId, new Set([approvalId]))
  return best ? (best as { id: string }).id : null
}

/**
 * Repairs an approval's branch wiring to what the runtime actually honors:
 *
 *  1. A handle-less line out of a Human Approval is the legacy "continue when
 *     approved" continuation — the engine only activates the branch a decision
 *     selects, so such a line is rewritten to the `approved` handle it meant.
 *  2. A fresh step on a `rejected` line is a zero-predecessor node: the engine
 *     runs those at the very start of every run (before anything is declined)
 *     and the line itself never carries signal. Such a step is removed and the
 *     `rejected` line is re-pointed BACK to the work the approval reviews — a
 *     real revision loop.
 *  3. A line into a merge names the input port it lands on, so nothing
 *     anchors to thin air (the merge card draws `target-1` and `target-2`).
 *
 * Deterministic and idempotent: a repaired template repairs to itself.
 */
export function repairApprovalBranches(template: WorkflowTemplate): WorkflowTemplate {
  const def = structuredClone(template.definition)
  const approvalIds = new Set(def.nodes.filter(node => node.type === 'human_approval').map(node => node.id))

  // 1. Legacy plain continuation out of an approval.
  for (const edge of def.edges) {
    if (approvalIds.has(edge.source) && (edge.sourceHandle === undefined || edge.sourceHandle === null)) {
      edge.sourceHandle = 'approved'
    }
  }

  // 2. Fresh decline steps become real revision loops.
  const forwardIn = new Map<string, number>()
  for (const edge of def.edges) {
    if (isLoopSourceHandle(edge.sourceHandle) || edge.sourceHandle === 'error') continue
    forwardIn.set(edge.target, (forwardIn.get(edge.target) || 0) + 1)
  }
  const removed = new Set<string>()
  const revisionByApproval = new Map<string, string>()
  let fixSeq = 0
  for (const edge of [...def.edges]) {
    if (edge.sourceHandle !== 'rejected') continue
    if (!approvalIds.has(edge.source)) continue
    if ((forwardIn.get(edge.target) || 0) > 0) continue // already a real backward loop
    const target = revisionByApproval.get(edge.source) ?? rejectionRevisionTarget(def, edge.source)
    if (target && target !== edge.target) revisionByApproval.set(edge.source, target)
    removed.add(edge.target)
    def.edges.splice(def.edges.indexOf(edge), 1)
  }
  if (removed.size) {
    for (const [approvalId, target] of revisionByApproval) {
      fixSeq += 1
      def.edges.push({ id: `fix-rev-${fixSeq}`, source: approvalId, target, sourceHandle: 'rejected' })
    }
    def.nodes = def.nodes.filter(node => !removed.has(node.id))
    def.edges = def.edges.filter(edge => !removed.has(edge.source) && !removed.has(edge.target))
  }

  // 3. Merge lines name the input port they land on.
  const mergeIds = new Set(def.nodes.filter(node => node.type === 'merge').map(node => node.id))
  const named = new Map<string, number>()
  for (const edge of def.edges) {
    if (!mergeIds.has(edge.target)) continue
    if (edge.targetHandle === 'target-1' || edge.targetHandle === 'target-2') continue
    const count = named.get(edge.target) || 0
    edge.targetHandle = count % 2 === 0 ? 'target-1' : 'target-2'
    named.set(edge.target, count + 1)
  }

  return { ...template, definition: def }
}
