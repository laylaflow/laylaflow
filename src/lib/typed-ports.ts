/**
 * Typed ports — schema-aware mismatch detection for canvas edges.
 *
 * LaylaFlow now keeps a typed port registry per (node-type, handle),
 * computes a per-edge compatibility verdict, and the overlay component
 * renders a red chip on every incompatible edge with a tooltip explaining
 * the mismatch.
 *
 * This module is pure logic — no React. The overlay component lives in
 * typed-edges-overlay.tsx and reads from this registry.
 *
 * Strictly additive: a new file. The existing `validateCanvasConnection`
 * in src/lib/canvas-graph.ts (which validates structural connection rules
 * like condition/route handles) is left untouched. This module handles
 * the orthogonal concern of *type* compatibility, not structural validity.
 */

import { isSubNodeType } from './sub-nodes'
import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'

/** A primitive or domain type. Domain types are application-shaped records. */
export type PortType =
  | 'any'
  | 'string'
  | 'number'
  | 'boolean'
  | 'object'
  | 'array'
  // Domain types — each maps to a JSON schema fragment in DOMAIN_SCHEMAS below.
  | 'event'
  | 'email'
  | 'sheet'
  | 'message'
  | 'user'
  | 'record'
  | 'ai_response'
  | 'ai_usage'
  | 'approval_result'

/** A single port: one handle on a node, with a list of acceptable types. */
interface PortSpec {
  /** Stable handle id matching React Flow Handle id (e.g. "source-1", "true", "false"). */
  handle: string
  /** One or more acceptable types. The edge is compatible if any match. */
  types: PortType[]
}

/**
 * Per-node-type port specs. The handle ids match the React Flow Handle ids
 * used by custom-nodes.tsx (e.g. source-1, true, false, primary, secondary).
 * For nodes with a single default source/target handle and no explicit id,
 * we use the wildcard '*' which matches any handle on the other side.
 *
 * Sources are kept conservative: we only add types when the node actually
 * emits that shape. Targets are kept liberal: many targets accept `any`
 * because LaylaFlow nodes commonly consume raw upstream output.
 */
export const PORT_REGISTRY: Record<string, { sources: PortSpec[]; targets: PortSpec[] }> = {
  // ── Triggers ──────────────────────────────────────────────────────────────
  webhook_trigger: {
    sources: [{ handle: '*', types: ['event'] }],
    targets: [],
  },
  manual_trigger: {
    sources: [{ handle: '*', types: ['event'] }],
    targets: [],
  },
  conversation_trigger: {
    sources: [{ handle: '*', types: ['message'] }],
    targets: [],
  },
  jarvis_trigger: {
    sources: [{ handle: '*', types: ['message'] }],
    targets: [],
  },
  schedule_trigger: {
    sources: [{ handle: '*', types: ['event'] }],
    targets: [],
  },
  event_trigger: {
    sources: [{ handle: '*', types: ['event'] }],
    targets: [],
  },
  form_trigger: {
    sources: [{ handle: '*', types: ['event'] }],
    targets: [],
  },
  email_trigger: {
    sources: [{ handle: '*', types: ['event'] }],
    targets: [],
  },
  error_trigger: {
    sources: [{ handle: '*', types: ['event'] }],
    targets: [],
  },
  whatsapp_trigger: {
    sources: [{ handle: '*', types: ['event'] }],
    targets: [],
  },
  payment_trigger: {
    sources: [{ handle: '*', types: ['event'] }],
    targets: [],
  },
  rss_trigger: {
    sources: [{ handle: '*', types: ['event'] }],
    targets: [],
  },
  subworkflow_trigger: {
    sources: [{ handle: '*', types: ['event'] }],
    targets: [],
  },
  trigger: {
    sources: [{ handle: '*', types: ['event'] }],
    targets: [],
  },

  // ── Actions ──────────────────────────────────────────────────────────────
  http_request: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['object', 'any'] }],
  },
  gmail_send: {
    sources: [{ handle: '*', types: ['email'] }],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  slack_message: {
    sources: [{ handle: '*', types: ['message'] }],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  whatsapp_message: {
    sources: [{ handle: '*', types: ['message'] }],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  integration_action: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  custom_connector: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['object', 'any'] }],
  },
  spreadsheet: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  zendesk_ticket: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  freshdesk_ticket: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  helpscout_conversation: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  calendar_event: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  github: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  mcp_tool: {
    sources: [{ handle: '*', types: ['string', 'object', 'any'] }],
    targets: [{ handle: '*', types: ['object', 'any'] }],
  },
  action: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['any'] }],
  },

  // ── AI & LLM ──────────────────────────────────────────────────────────────
  ai_agent: {
    sources: [{ handle: '*', types: ['ai_response', 'object'] }],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  openai_completion: {
    sources: [{ handle: '*', types: ['string', 'ai_response'] }],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  rag_query: {
    sources: [{ handle: '*', types: ['ai_response', 'object'] }],
    // The query is typed text on the node itself; the run never reads the
    // connected node's output into it, so no upstream shape can mismatch.
    targets: [{ handle: '*', types: ['any'] }],
  },

  // ── Logic & Flow ──────────────────────────────────────────────────────────
  condition: {
    // Condition passes through its input on either branch, so the source
    // emits 'object' (every domain type is assignable to object). This lets
    // us validate downstream edges meaningfully.
    sources: [
      { handle: 'true', types: ['object', 'any'] },
      { handle: 'false', types: ['object', 'any'] },
    ],
    targets: [{ handle: '*', types: ['object', 'any'] }],
  },
  router: {
    // Router passes through its input on every route.
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['object', 'any'] }],
  },
  merge: {
    sources: [{ handle: '*', types: ['array', 'object', 'any'] }],
    // Merge appends any upstream object (wrapping non-list outputs), so it
    // accepts every shape. Flagging objects as mismatches was a false positive.
    targets: [{ handle: '*', types: ['any'] }],
  },
  iterator: {
    sources: [{ handle: '*', types: ['array', 'any'] }],
    targets: [{ handle: '*', types: ['array', 'any'] }],
  },
  aggregator: {
    sources: [{ handle: '*', types: ['array', 'object', 'any'] }],
    targets: [{ handle: '*', types: ['array', 'any'] }],
  },
  human_approval: {
    sources: [
      { handle: 'approved', types: ['approval_result'] },
      { handle: 'rejected', types: ['approval_result'] },
      { handle: '*', types: ['approval_result'] },
    ],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  sub_workflow: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['object', 'any'] }],
  },
  loop: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['object', 'any'] }],
  },
  wait: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['object', 'any'] }],
  },

  // ── Transform ────────────────────────────────────────────────────────────
  set_variable: {
    // Set variable emits the value it set, which can be anything — but most
    // commonly the upstream input, which is an object. Use 'object' so
    // downstream edges can be validated.
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['object', 'any'] }],
  },
  transform: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['object', 'any'] }],
  },
  formula: {
    // Formula evaluates an expression; result type depends on the expression.
    // Use 'any' so we never falsely flag a downstream mismatch.
    sources: [{ handle: '*', types: ['any'] }],
    targets: [{ handle: '*', types: ['any'] }],
  },
  mapper: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['object', 'any'] }],
  },
  code: {
    // Code runs arbitrary expression; result is untyped.
    sources: [{ handle: '*', types: ['any'] }],
    targets: [{ handle: '*', types: ['any'] }],
  },
  convert: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['object', 'any'] }],
  },
  data_compare: { sources: [{ handle: '*', types: ['object', 'array'] }], targets: [{ handle: '*', types: ['array', 'object', 'any'] }] },
  file: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['object', 'any'] }],
  },
  respond_to_webhook: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['object', 'any'] }],
  },
  delay: {
    // Delay passes through its input unchanged.
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['object', 'any'] }],
  },

  // ── Steps that were missing from the table (they showed as "unknown") ───
  javascript: {
    // Runs the user's own script; the result is untyped.
    sources: [{ handle: '*', types: ['any'] }],
    targets: [{ handle: '*', types: ['any'] }],
  },
  python: {
    // Runs the user's own Python in the hardened subprocess; the result is untyped.
    sources: [{ handle: '*', types: ['any'] }],
    targets: [{ handle: '*', types: ['any'] }],
  },
  format_social: {
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  manual_handoff: {
    // Pauses for a person to finish a platform action, then passes the run's data on.
    sources: [{ handle: '*', types: ['object', 'any'] }],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  data_store: {
    // Reads or writes saved records; returns the record(s) or a write receipt.
    sources: [{ handle: '*', types: ['record', 'object', 'any'] }],
    targets: [{ handle: '*', types: ['string', 'object', 'any'] }],
  },
  // Plug-in steps attach to an AI step and carry no data along an edge.
  chat_model: {
    sources: [{ handle: '*', types: ['any'] }],
    targets: [],
  },
  memory: {
    sources: [{ handle: '*', types: ['any'] }],
    targets: [],
  },
  tool: {
    sources: [{ handle: '*', types: ['any'] }],
    targets: [],
  },
  glass_node: {
    // Older saved workflows only; kept so they stay readable.
    sources: [{ handle: '*', types: ['any'] }],
    targets: [{ handle: '*', types: ['any'] }],
  },
}

export interface EdgeTypeVerdict {
  edgeId: string
  /** 'compatible' | 'mismatch' | 'unknown' */
  verdict: 'compatible' | 'mismatch' | 'unknown'
  /** Type the source is emitting on this edge. */
  sourceType: PortType | null
  /** Type the target is expecting on this handle. */
  targetType: PortType | null
  /** Human-readable explanation; shown in the edge tooltip. */
  reason: string
}

/** Domain types that are JSON objects (assignable to `object`). */
const DOMAIN_OBJECT_TYPES: Set<PortType> = new Set<PortType>([
  'event', 'email', 'message', 'approval_result', 'ai_response',
  'user', 'record', 'sheet',
])

/**
 * True if `from` is assignable to `to`. Domain types (event, email, etc.)
 * are JSON records, so they are assignable to `object`. `array` is also
 * assignable to `object` (an array is structured JSON data). `any` on
 * either side is permissive: it matches everything.
 */
function assignable(from: PortType, to: PortType): boolean {
  if (from === 'any' || to === 'any') return true
  if (from === to) return true
  if (to === 'object' && (DOMAIN_OBJECT_TYPES.has(from) || from === 'array')) return true
  return false
}

/** Resolve the source port spec for a node + handle, defaulting to `any`. */
function resolveSourcePort(node: WorkflowNode, handle: string | undefined): PortSpec | null {
  const reg = PORT_REGISTRY[node.type]
  if (!reg) return null
  // Exact match first, then wildcard.
  return reg.sources.find(p => p.handle === handle) ?? reg.sources.find(p => p.handle === '*') ?? null
}

/** Resolve the target port spec for a node + handle, defaulting to `any`. */
function resolveTargetPort(node: WorkflowNode, handle: string | undefined): PortSpec | null {
  const reg = PORT_REGISTRY[node.type]
  if (!reg) return null
  return reg.targets.find(p => p.handle === handle) ?? reg.targets.find(p => p.handle === '*') ?? null
}

/**
 * Edge verdict for a (source types, target types) pair.
 *
 * - 'compatible': at least one (source, target) pair is assignable.
 * - 'mismatch':   no pair is assignable, AND both sides have at least one
 *                 concrete (non-`any`) type, so we can be confident this is
 *                 a real mismatch.
 * - 'unknown':    one or both sides have only `any` (i.e. we genuinely cannot
 *                 tell whether they're compatible). The overlay component
 *                 renders nothing in this case so we never visually penalize
 *                 the user for an under-specified registry entry.
 */
function edgeVerdict(sourceTypes: PortType[], targetTypes: PortType[]): 'compatible' | 'mismatch' | 'unknown' {
  const sConcrete = sourceTypes.filter(t => t !== 'any')
  const tConcrete = targetTypes.filter(t => t !== 'any')
  // If either side is purely 'any', we cannot validate.
  if (sConcrete.length === 0 || tConcrete.length === 0) return 'unknown'
  // Compatible if any (s, t) pair is assignable.
  if (sConcrete.some(s => tConcrete.some(t => assignable(s, t)))) return 'compatible'
  return 'mismatch'
}

/**
 * Walk every edge in the definition and compute a per-edge type verdict.
 * Pure function — does not modify the workflow.
 *
 * The verdict 'unknown' is reserved for the case where one or both sides
 * have no registered port (e.g. legacy node types or nodes missing from
 * the registry). The overlay component will render nothing on those edges
 * so we never visually penalize the user for an unknown node type.
 */
export function computeEdgeTypeVerdicts(definition: WorkflowDefinition): EdgeTypeVerdict[] {
  const byId = new Map(definition.nodes.map(n => [n.id, n]))
  const verdicts: EdgeTypeVerdict[] = []
  for (const edge of definition.edges) {
    const sourceNode = byId.get(edge.source)
    const targetNode = byId.get(edge.target)
    // A plug-in connection (a Chat Model into its step) carries no data, so it has no type to check.
    if (sourceNode && isSubNodeType(sourceNode.type)) continue
    if (!sourceNode || !targetNode) {
      verdicts.push({
        edgeId: edge.id,
        verdict: 'unknown',
        sourceType: null,
        targetType: null,
        reason: 'Edge points to a missing node',
      })
      continue
    }
    const sourcePort = resolveSourcePort(sourceNode, edge.sourceHandle)
    const targetPort = resolveTargetPort(targetNode, edge.targetHandle)
    if (!sourcePort || !targetPort) {
      // One side has no registered port. Don't penalize visually.
      verdicts.push({
        edgeId: edge.id,
        verdict: 'unknown',
        sourceType: sourcePort?.types[0] ?? null,
        targetType: targetPort?.types[0] ?? null,
        reason: 'Type information is not available for this node',
      })
      continue
    }
    let verdict = edgeVerdict(sourcePort.types, targetPort.types)
    // The loop step reads its list from its own setting, so a plain object response (an HTTP reply, a record) that
    // carries the list is fine once the step names it. Domain shapes such as events stay mismatches.
    if (verdict === 'mismatch' && targetNode.type === 'iterator' && sourcePort.types.includes('object')) {
      const named = typeof targetNode.data?.items === 'string' && targetNode.data.items.trim() !== ''
      if (named) verdict = 'compatible'
    }
    const firstSource = sourcePort.types[0] ?? null
    const firstTarget = targetPort.types[0] ?? null
    if (verdict === 'compatible') {
      verdicts.push({
        edgeId: edge.id,
        verdict: 'compatible',
        sourceType: firstSource,
        targetType: firstTarget,
        reason: 'Types compatible',
      })
    } else if (verdict === 'mismatch') {
      verdicts.push({
        edgeId: edge.id,
        verdict: 'mismatch',
        sourceType: firstSource,
        targetType: firstTarget,
        reason: `Expected ${targetPort.types.filter(t => t !== 'any').join(' | ')}, source emits ${sourcePort.types.filter(t => t !== 'any').join(' | ')}`,
      })
    } else {
      verdicts.push({
        edgeId: edge.id,
        verdict: 'unknown',
        sourceType: firstSource,
        targetType: firstTarget,
        reason: 'Type information is incomplete for this edge',
      })
    }
  }
  return verdicts
}

/** Convenience: return only the mismatches, for callers that don't care about compatible edges. */
export function findTypeMismatches(definition: WorkflowDefinition): EdgeTypeVerdict[] {
  return computeEdgeTypeVerdicts(definition).filter(v => v.verdict === 'mismatch')
}
