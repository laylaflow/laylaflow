/**
 * Auto-Diagnostic Flow Correction — AI fallback for unknown mismatches.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: none of those offer AI-assisted remediation for misconfigured
 * nodes. Commit add4d4e added deterministic auto-fix for the 80% case
 * (event → string, object → array, etc.). This module handles the 20%
 * complex case by asking the existing /api/v1/ai/workflows/generate
 * endpoint to design a 3-node bridge workflow (trigger + intermediary +
 * target), then extracting just the intermediary node and wiring it
 * into the user's actual workflow.
 *
 * Strictly additive: a new file. No existing code is modified. The AI
 * call reuses the existing generate endpoint (no new endpoint, no schema
 * migration, no new npm dependency). The endpoint's existing
 * sanitization, secret-stripping, rate limiting, and budget enforcement
 * all apply for free.
 *
 * The flow is:
 *   1. buildAiAutoFixPrompt(verdict, sourceNode, targetNode) — pure
 *      function, builds a constrained prompt describing the source and
 *      target node types and the type mismatch.
 *   2. requestAiAutoFix(verdict, definition, projectId, workflowId) —
 *      async function, calls the existing endpoint, returns an
 *      AutoFixProposal with the AI-generated intermediary node, or null
 *      on failure.
 *   3. extractIntermediaryFromAiResponse(response, sourceType,
 *      targetType) — pure function, finds the intermediary node in the
 *      AI-generated workflow by excluding trigger and approval nodes.
 *
 * Tests cover the prompt builder and the response parser; the actual AI
 * call is mocked.
 */

import { api } from '@/lib/api-client'
import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'
import type { EdgeTypeVerdict } from '@/lib/typed-ports'
import { nodeOutputRef, type AutoFixProposal } from '@/lib/auto-fix'

/** Maximum prompt length to keep the request well under the endpoint's
 *  12,000-character limit. */
const MAX_PROMPT_CHARS = 2000

/**
 * Build the constrained prompt for the AI. Asks for a 3-node workflow
 * (trigger + intermediary + target) that bridges the type gap, so we
 * can extract just the intermediary from the response.
 *
 * Pure function — easy to unit-test without mocking the API.
 */
export function buildAiAutoFixPrompt(
  verdict: EdgeTypeVerdict,
  sourceNode: WorkflowNode,
  targetNode: WorkflowNode,
): string {
  const sourceLabel = String(sourceNode.data?.label ?? sourceNode.type)
  const targetLabel = String(targetNode.data?.label ?? targetNode.type)
  const prompt = [
    `A workflow has a type mismatch on an edge:`,
    `- Source node: type "${sourceNode.type}", label "${sourceLabel}", emits values of type "${verdict.sourceType ?? 'unknown'}".`,
    `- Target node: type "${targetNode.type}", label "${targetLabel}", accepts values of type "${verdict.targetType ?? 'unknown'}".`,
    `- The mismatch reason: ${verdict.reason}.`,
    ``,
    `Design a 3-node workflow that bridges this gap: a manual_trigger, ONE intermediary transform node (use set_variable, mapper, formula, or code only — never a side-effect node like http_request, slack_message, whatsapp_message or integration_action), and a node of type "${targetNode.type}". The intermediary must convert the source's output shape into the target's expected input shape. Configure the intermediary's data fields with sensible default values (no real credentials). Inside the intermediary's expressions, read the source node's output exactly as ${nodeOutputRef(sourceNode.id)} (for example ${nodeOutputRef(sourceNode.id)}.text); other node references will not exist at run time. Return only the JSON workflow.`,
  ].join('\n')
  // Truncate defensively so we never exceed the endpoint limit.
  return prompt.length > MAX_PROMPT_CHARS ? prompt.slice(0, MAX_PROMPT_CHARS) : prompt
}

/**
 * Response shape from the existing /api/v1/ai/workflows/generate endpoint.
 * Mirrors the contract documented in src/app/api/v1/ai/workflows/generate/route.ts.
 */
interface AiGenerateResponse {
  definition: WorkflowDefinition
  reviewRequired: Array<{ nodeId: string; label: string; type: string }>
  configurationWarnings: string[]
  saved: boolean
  executed: boolean
}

/** The only node types an AI-suggested bridge may use: pure transforms with no side effects. */
const BRIDGE_NODE_TYPES = new Set(['set_variable', 'mapper', 'formula', 'code'])

function hasText(value: unknown): boolean {
  return typeof value === 'string' ? value.trim().length > 0 : value !== undefined && value !== null
}

/** True when a transform node carries the settings its executor requires. */
export function isRunnableBridgeNode(node: WorkflowNode): boolean {
  if (!BRIDGE_NODE_TYPES.has(node.type)) return false
  const data = node.data ?? {}
  switch (node.type) {
    case 'set_variable': return hasText(data.variableName)
    case 'formula': return hasText(data.expression)
    case 'code': return hasText(data.code)
    case 'mapper': return hasText(data.mapping)
    default: return false
  }
}

/**
 * Pick the first node of the AI workflow that is a runnable pure transform.
 * Triggers, approvals, side-effect nodes and nodes of the target's own type
 * are never accepted, whatever the model returned. Pure function.
 */
export function extractIntermediaryFromAiResponse(
  response: AiGenerateResponse,
): WorkflowNode | null {
  const nodes = response.definition?.nodes
  if (!Array.isArray(nodes)) return null
  return nodes.find(isRunnableBridgeNode) ?? null
}

/**
 * Build a proposal that wires the AI-generated intermediary node into
 * the user's actual workflow, between the source and target of the
 * mismatched edge.
 *
 * Pure function. Returns null if the response has no intermediary.
 */
export function buildAiAutoFixProposal(
  verdict: EdgeTypeVerdict,
  definition: WorkflowDefinition,
  response: AiGenerateResponse,
): AutoFixProposal | null {
  const intermediary = extractIntermediaryFromAiResponse(response)
  if (!intermediary) return null

  // Re-id the intermediary so it doesn't collide with existing nodes.
  const newNode: WorkflowNode = {
    ...intermediary,
    id: `node-${crypto.randomUUID()}`,
    // Place it at the midpoint between the source and target nodes.
    position: midpointBetween(definition, verdict),
  }

  const edge = definition.edges.find(e => e.id === verdict.edgeId)
  if (!edge) return null
  const sourceHandle = edge.sourceHandle
  const targetHandle = edge.targetHandle

  const addEdges = [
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

  return {
    kind: 'ai_bridge',
    description: `AI suggested a ${newNode.type.replace(/_/g, ' ')} node to bridge the type gap. Review its settings after applying; it was not run or tested.`,
    node: newNode,
    addEdges,
    removeEdgeIds: [verdict.edgeId],
    mappingHint: 'Open the target node and check how it reads the inserted node.',
  }
}

function midpointBetween(definition: WorkflowDefinition, verdict: EdgeTypeVerdict): { x: number; y: number } {
  const edge = definition.edges.find(e => e.id === verdict.edgeId)
  if (!edge) return { x: 0, y: 0 }
  const source = definition.nodes.find(n => n.id === edge.source)
  const target = definition.nodes.find(n => n.id === edge.target)
  if (!source || !target) return { x: 0, y: 0 }
  return {
    x: (source.position.x + target.position.x) / 2,
    y: (source.position.y + target.position.y) / 2,
  }
}

/**
 * Request an AI auto-fix from the existing /api/v1/ai/workflows/generate
 * endpoint. Returns a proposal that can be applied via the existing
 * applyAutoFix function, or null on any failure (the modal will show
 * an error toast and fall back to Manual Fix).
 *
 * This is the only async function in this module; the other exports are
 * pure and synchronous so they can be unit-tested without mocking.
 */
export async function requestAiAutoFix(
  verdict: EdgeTypeVerdict,
  definition: WorkflowDefinition,
  projectId: string,
  workflowId: string,
): Promise<AutoFixProposal | null> {
  const edge = definition.edges.find(e => e.id === verdict.edgeId)
  if (!edge) return null
  const sourceNode = definition.nodes.find(n => n.id === edge.source)
  const targetNode = definition.nodes.find(n => n.id === edge.target)
  if (!sourceNode || !targetNode) return null

  const description = buildAiAutoFixPrompt(verdict, sourceNode, targetNode)
  try {
    const response = await api.post<AiGenerateResponse>(
      '/api/v1/ai/workflows/generate',
      { projectId, workflowId, description },
    )
    if (!response.success || !response.data) return null
    return buildAiAutoFixProposal(verdict, definition, response.data)
  } catch {
    // Network errors, AI failures, schema mismatches — all surface as
    // null. The caller will show a toast and fall back to Manual Fix.
    return null
  }
}
