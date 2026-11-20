/**
 * AI-driven Next-Node Suggestions.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: Commit 8874af1 added static next-node suggestions — the same
 * 3 options for every webhook_trigger. This module makes them
 * context-aware: it looks at the whole workflow so far (the selected
 * node + its upstream chain) and asks the existing
 * /api/v1/ai/workflows/generate endpoint to suggest the next 1-3
 * nodes based on what's already there.
 *
 * Strictly additive: a new file. No existing code is modified. The AI
 * call reuses the existing generate endpoint with a constrained prompt
 * asking for a 3-node "extension" workflow (current node → suggested
 * intermediary → suggested target). The endpoint's existing
 * sanitization, secret-stripping, rate limiting, budget enforcement,
 * and approval-gate insertion all apply for free. We extract just the
 * suggested nodes from the AI response and present them in the same
 * NextNodeSuggestion shape the static rules use.
 *
 * The popover always shows the static suggestions first (instant),
 * then offers an "Ask AI for more" button when the user wants
 * context-aware options. This way the user is never blocked waiting
 * for an AI call.
 */

import { api } from '@/lib/api-client'
import { getNodeTypeConfig } from '@/lib/node-config'
import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'
import type { NextNodeSuggestion } from '@/lib/next-node-rules'

/** Response shape from the existing /api/v1/ai/workflows/generate endpoint. */
interface AiGenerateResponse {
  definition: WorkflowDefinition
  reviewRequired: Array<{ nodeId: string; label: string; type: string }>
  configurationWarnings: string[]
  saved: boolean
  executed: boolean
}

/** Build the constrained prompt for the AI. Pure function — easy to
 *  unit-test without mocking the API. */
export function buildAiNextNodePrompt(
  selectedNode: WorkflowNode,
  workflowDefinition: WorkflowDefinition,
): string {
  // Build a short summary of the workflow so the AI has context.
  const existingChain = workflowDefinition.nodes
    .slice(0, 10) // cap to keep the prompt small
    .map(n => {
      const label = String(n.data?.label ?? n.type)
      return `- ${n.id} (${n.type}, label: "${label}")`
    })
    .join('\n')

  const edgesSummary = workflowDefinition.edges
    .slice(0, 15)
    .map(e => `- ${e.source} → ${e.target}`)
    .join('\n')

  const selectedLabel = String(selectedNode.data?.label ?? selectedNode.type)

  return [
    `Suggest the next 1-3 nodes to add AFTER the currently-selected node in this workflow. Return only a small JSON workflow extension: the selected node (id: "${selectedNode.id}", type: "${selectedNode.type}", label: "${selectedLabel}") as the first node, followed by 1-3 suggested next nodes wired in sequence.`,
    ``,
    `Current workflow context (for your reference; do not include these existing nodes in your output, only the new ones after "${selectedNode.id}"):`,
    `Nodes:`,
    existingChain || '(none)',
    `Edges:`,
    edgesSummary || '(none)',
    ``,
    `Rules:`,
    `- Only use these node types: manual_trigger, webhook_trigger, http_request, condition, set_variable, code, delay, slack_message, whatsapp_message, openai_completion, gmail_send, ai_agent, sub_workflow, router, iterator, aggregator, formula, mapper, rag_query, custom_connector, integration_action, human_approval.`,
    `- The first node in your output MUST be the selected node (id "${selectedNode.id}", type "${selectedNode.type}") verbatim, so the existing canvas can wire to your suggestions.`,
    `- Keep it to 1-3 NEW nodes after the selected one.`,
    `- Use real configuration keys for each node type.`,
    `- Do not invent credential IDs; leave credentialId empty.`,
    `- Return only the JSON workflow definition.`,
  ].join('\n')
}

/**
 * Extract the AI's suggested next nodes from the generate endpoint's
 * response. The endpoint returns a full workflow; we want just the
 * nodes that come AFTER the selected node id (the first node in the
 * AI's output).
 *
 * Pure function — easy to unit-test with synthetic responses.
 */
export function extractAiNextNodes(
  response: AiGenerateResponse,
  selectedNodeId: string,
  maxSuggestions = 3,
): NextNodeSuggestion[] {
  const aiNodes = response.definition.nodes
  if (aiNodes.length === 0) return []

  // Find the selected node's position in the AI output. If the AI
  // didn't echo the selected node (e.g. it inserted a manual_trigger
  // instead), treat all AI nodes as suggestions.
  const selectedIndexInAi = aiNodes.findIndex(n => n.id === selectedNodeId)
  const startIndex = selectedIndexInAi >= 0 ? selectedIndexInAi + 1 : 0

  // Skip trigger / approval nodes the endpoint may have auto-inserted.
  const CONTEXT_TYPES = new Set(['manual_trigger', 'webhook_trigger', 'trigger', 'human_approval'])
  const candidates = aiNodes
    .slice(startIndex)
    .filter(n => !CONTEXT_TYPES.has(n.type))
    .slice(0, maxSuggestions)

  // Map each candidate to a NextNodeSuggestion. We use the node's label
  // as the reason (the AI doesn't return a separate reason field).
  return candidates.map((node, idx) => {
    const config = getNodeTypeConfig(node.type)
    const label = String(node.data?.label ?? config?.label ?? node.type)
    return {
      type: node.type,
      reason: label,
      priority: idx + 1,
    }
  })
}

/**
 * Request AI-driven next-node suggestions from the existing
 * /api/v1/ai/workflows/generate endpoint. Returns the suggestions or
 * null on any failure (the popover will fall back to the static rules
 * and surface an error toast).
 *
 * This is the only async function in this module; the other exports
 * are pure and synchronous so they can be unit-tested without mocking.
 */
export async function requestAiNextNodeSuggestions(
  selectedNode: WorkflowNode,
  workflowDefinition: WorkflowDefinition,
  projectId: string,
  workflowId: string,
): Promise<NextNodeSuggestion[] | null> {
  const description = buildAiNextNodePrompt(selectedNode, workflowDefinition)
  try {
    const response = await api.post<AiGenerateResponse>(
      '/api/v1/ai/workflows/generate',
      { projectId, workflowId, description },
    )
    if (!response.success || !response.data) return null
    return extractAiNextNodes(response.data, selectedNode.id)
  } catch {
    return null
  }
}
