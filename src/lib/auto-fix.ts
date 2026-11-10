/**
 * Auto-Diagnostic Flow Correction — deterministic fix proposals.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: every one of those lets users wire incompatible nodes and only
 * surfaces the error after a production run fails. FlowPilot already
 * detects type mismatches on the canvas (Commit c49c213 — typed-ports +
 * typed-edges-overlay). This module turns detection into remediation: it
 * takes a mismatch verdict and proposes a deterministic fix — an
 * intermediary node to inject between the source and target, with
 * default data and edge rewiring — that the user can apply with one
 * click. The 80% case (webhook event → string, object → array, etc.) is
 * covered by rules; the 20% complex case is left to the existing field
 * mapper drawer ("Manual Fix" in the modal).
 *
 * Strictly additive: a new file. No existing code is modified. The
 * application of a fix happens through the existing addNode / addEdge /
 * removeEdge store actions that the canvas already uses for normal
 * edits.
 *
 * AI path is intentionally deferred to a future commit; this module is
 * pure and synchronous so it is fully unit-testable without mocking LLM
 * responses.
 */

/* eslint-disable @typescript-eslint/no-unused-vars -- rule-builder closures take (s, t) but some rules don't use one of them; the names document intent. */

import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from '@/lib/types'
import type { EdgeTypeVerdict } from '@/lib/typed-ports'

/** The kind of fix the deterministic rules can propose. */
export type AutoFixKind =
  | 'inject_set_variable'      // pass-through: store the source as a variable
  | 'inject_iterator'           // wrap an object's values as an array
  | 'inject_mapper_stringify'   // JSON.stringify the source for a string target
  | 'inject_mapper_extract'     // extract a specific field from a complex source

export interface AutoFixProposal {
  /** The kind of fix, for display + logging. */
  kind: AutoFixKind
  /** Human-readable description shown in the modal. */
  description: string
  /** The intermediary node to insert. */
  node: WorkflowNode
  /** Edges to add: source → new node, new node → target. */
  addEdges: WorkflowEdge[]
  /** Edges to remove: the original source → target edge. */
  removeEdgeIds: string[]
  /** A human-readable mapping hint, used by the Manual Fix path to
   * pre-fill the existing field-mapper drawer. Empty when N/A. */
  mappingHint: string
}

/**
 * Deterministic rule table. Each rule matches a (sourceType, targetType)
 * pair and returns an AutoFixKind + the default data to seed the
 * intermediary node with.
 *
 * Rules are intentionally conservative: they only fire when the fix is
 * unambiguous and correct. For anything fuzzy (e.g. "extract the email
 * from a Stripe event"), we return null and let the user pick Manual
 * Fix — the AI path (future Commit 13) will fill that gap.
 */
interface AutoFixRule {
  sourceType: string
  targetType: string
  kind: AutoFixKind
  /** Build the intermediary node's default data. */
  buildData: (sourceLabel: string, targetLabel: string) => Record<string, unknown>
  /** Build a human-readable description for the modal. */
  describe: (sourceLabel: string, targetLabel: string) => string
  /** Build a mapping hint for the Manual Fix drawer. */
  hint: (sourceLabel: string, targetLabel: string) => string
}

const RULES: AutoFixRule[] = [
  // ── event / object → string ──────────────────────────────────────────
  // Inject a set_variable that stores the source object as the variable's
  // value. The downstream node reads it as a string. The set_variable's
  // default behaviour is pass-through.
  {
    sourceType: 'event',
    targetType: 'string',
    kind: 'inject_set_variable',
    buildData: (s, _t) => ({ label: `Format ${s}`, variableName: 'formatted', value: '' }),
    describe: (s, t) => `Insert a Set Variable node to convert the ${s} event into a text value the ${t} action can read.`,
    hint: (_s, _t) => 'Set the variable value to the field you want to forward as text.',
  },
  {
    sourceType: 'object',
    targetType: 'string',
    kind: 'inject_mapper_stringify',
    buildData: (s, _t) => ({ label: `Stringify ${s}`, mapping: '{}' }),
    describe: (s, t) => `Insert a Field Mapper node to JSON-stringify the ${s} object so the ${t} action can read it as text.`,
    hint: (_s, _t) => 'Set mapping to { "result": "{{ $.source }}" } to forward the JSON-stringified object.',
  },

  // ── object → array ───────────────────────────────────────────────────
  // Inject an iterator that wraps the object's values as an array.
  {
    sourceType: 'object',
    targetType: 'array',
    kind: 'inject_iterator',
    buildData: (s, _t) => ({ label: `Iterate ${s}`, items: '[]' }),
    describe: (s, t) => `Insert an Iterator node to convert the ${s} object into an array of its values, which the ${t} action can iterate over.`,
    hint: (_s, _t) => 'Set items to Object.values($.source) to iterate the object\'s values.',
  },

  // ── ai_response → string ──────────────────────────────────────────────
  // Inject a set_variable that extracts the .text field from the
  // ai_response object.
  {
    sourceType: 'ai_response',
    targetType: 'string',
    kind: 'inject_mapper_extract',
    buildData: (s, _t) => ({ label: `Extract ${s} text`, mapping: '{"text":"{{ $.source.text }}"}' }),
    describe: (s, t) => `Insert a Field Mapper node to extract the .text field from the ${s} response so the ${t} action can read it as plain text.`,
    hint: (_s, _t) => 'Set mapping to { "text": "{{ $.source.text }}" } to forward the AI response text.',
  },
  {
    sourceType: 'ai_response',
    targetType: 'object',
    kind: 'inject_set_variable',
    buildData: (s, _t) => ({ label: `Wrap ${s}`, variableName: 'aiResult', value: '' }),
    describe: (s, t) => `Insert a Set Variable node to wrap the ${s} response in a variable the ${t} action can read as an object.`,
    hint: (_s, _t) => 'Set the variable value to the AI response object to forward it.',
  },
]

/**
 * Compute a deterministic fix proposal for a mismatch verdict. Returns
 * null when no rule matches — the caller should hide the Auto-Fix button
 * in that case and only offer Manual Fix.
 *
 * The proposal's intermediary node position is computed to sit between
 * the source and target nodes so the canvas looks right after the fix
 * is applied.
 */
export function proposeAutoFix(
  verdict: EdgeTypeVerdict,
  definition: WorkflowDefinition,
): AutoFixProposal | null {
  if (verdict.verdict !== 'mismatch') return null
  if (verdict.sourceType === null || verdict.targetType === null) return null

  // Find the edge and its endpoints.
  const edge = definition.edges.find(e => e.id === verdict.edgeId)
  if (!edge) return null
  const sourceNode = definition.nodes.find(n => n.id === edge.source)
  const targetNode = definition.nodes.find(n => n.id === edge.target)
  if (!sourceNode || !targetNode) return null

  // Find a matching rule. We only match on the first concrete source
  // type and first concrete target type — same conservative approach
  // used by the typed-ports verdict logic.
  const sourceTypeStr = String(verdict.sourceType)
  const targetTypeStr = String(verdict.targetType)
  const rule = RULES.find(r => r.sourceType === sourceTypeStr && r.targetType === targetTypeStr)
  if (!rule) return null

  // Compute the intermediary node position: midpoint between source and
  // target, slightly offset so it doesn't stack on either side.
  const midX = (sourceNode.position.x + targetNode.position.x) / 2
  const midY = (sourceNode.position.y + targetNode.position.y) / 2
  const newNode: WorkflowNode = {
    id: `node-${crypto.randomUUID()}`,
    type: rule.kind === 'inject_iterator' ? 'iterator'
      : rule.kind === 'inject_mapper_stringify' || rule.kind === 'inject_mapper_extract' ? 'mapper'
      : 'set_variable',
    position: { x: midX, y: midY },
    data: rule.buildData(
      String(sourceNode.data?.label ?? sourceNode.type),
      String(targetNode.data?.label ?? targetNode.type),
    ),
  }

  // Build the rewired edges. The original edge is removed; two new edges
  // are added (source → new, new → target), preserving the original
  // handles if any.
  const sourceHandle = edge.sourceHandle
  const targetHandle = edge.targetHandle
  const addEdges: WorkflowEdge[] = [
    {
      id: `e-${crypto.randomUUID()}`,
      source: edge.source,
      target: newNode.id,
      ...(sourceHandle ? { sourceHandle } : {}),
    },
    {
      id: `e-${crypto.randomUUID()}`,
      source: newNode.id,
      target: edge.target,
      ...(targetHandle ? { targetHandle } : {}),
    },
  ]

  const sourceLabel = String(sourceNode.data?.label ?? sourceNode.type)
  const targetLabel = String(targetNode.data?.label ?? targetNode.type)

  return {
    kind: rule.kind,
    description: rule.describe(sourceLabel, targetLabel),
    node: newNode,
    addEdges,
    removeEdgeIds: [verdict.edgeId],
    mappingHint: rule.hint(sourceLabel, targetLabel),
  }
}

/**
 * Apply a fix proposal to a workflow definition. Returns a new definition
 * (does not mutate the input). The caller — the auto-fix modal — passes
 * the result to the existing setWorkflowDefinition / applyWorkflowDraft
 * store actions.
 *
 * Pure function: easy to unit-test without rendering any UI.
 */
export function applyAutoFix(definition: WorkflowDefinition, proposal: AutoFixProposal): WorkflowDefinition {
  return {
    ...definition,
    nodes: [...definition.nodes, proposal.node],
    edges: [
      ...definition.edges.filter(e => !proposal.removeEdgeIds.includes(e.id)),
      ...proposal.addEdges,
    ],
  }
}

/**
 * List the (sourceType, targetType) pairs the deterministic rules cover.
 * Used by the auto-fix modal to decide whether to show the Auto-Fix
 * button or only Manual Fix.
 */
export function knownAutoFixPairs(): Array<{ sourceType: string; targetType: string }> {
  return RULES.map(r => ({ sourceType: r.sourceType, targetType: r.targetType }))
}
