/**
 * Smart Next-Node Suggestions — static common-patterns table.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: none of those offer contextual next-node suggestions. Users
 * have to scan the full node palette every time they finish a node,
 * which is the #1 reason new users abandon automation platforms ("blank
 * canvas paralysis"). LaylaFlow now ranks the 2-3 most likely next
 * nodes for the currently-selected node and surfaces them inline; press
 * Tab (or click) to accept. Pure client-side, no AI calls — the table
 * encodes the most common workflow patterns observed in real-world
 * automations.
 *
 * Strictly additive: a new file. No existing code is modified. The
 * suggestions are computed entirely from the selected node's type +
 * the existing NODE_CATEGORIES registry; the suggestion UI uses the
 * existing addNode + setSelectedNode store actions.
 */

import { NODE_CATEGORIES } from '@/lib/node-config'
import type { WorkflowNode } from '@/lib/types'

export interface NextNodeSuggestion {
  /** The suggested node type (resolves via NODE_CATEGORIES). */
  type: string
  /** Why this is suggested — shown in the popover subtitle. */
  reason: string
  /** Confidence ranking (lower = higher priority). */
  priority: number
}

/**
 * The common-patterns table. Each entry maps a node type to the list of
 * node types most commonly added after it, in priority order. The
 * reasons are short and human-readable so the user understands *why*
 * LaylaFlow suggests each option.
 *
 * The table is intentionally conservative — it only suggests patterns
 * that are unambiguous and useful. Anything fuzzy is omitted so the
 * suggestions never feel arbitrary. Future commits can swap this static
 * table for an AI-driven suggestion engine; the function signature
 * stays the same.
 */
const NEXT_NODE_RULES: Record<string, Array<{ type: string; reason: string; priority: number }>> = {
  // Triggers almost always need an action or a condition next.
  webhook_trigger: [
    { type: 'condition', reason: 'Branch on the payload', priority: 1 },
    { type: 'http_request', reason: 'Fetch related data', priority: 2 },
    { type: 'ai_agent', reason: 'Summarize or classify the payload', priority: 3 },
  ],
  manual_trigger: [
    { type: 'http_request', reason: 'Call an API', priority: 1 },
    { type: 'set_variable', reason: 'Set up context', priority: 2 },
    { type: 'condition', reason: 'Branch the flow', priority: 3 },
  ],
  schedule_trigger: [
    { type: 'http_request', reason: 'Poll or refresh external data', priority: 1 },
    { type: 'condition', reason: 'Skip runs when nothing changed', priority: 2 },
    { type: 'ai_agent', reason: 'Summarize the periodic result', priority: 3 },
  ],
  event_trigger: [
    { type: 'condition', reason: 'Filter the incoming event', priority: 1 },
    { type: 'http_request', reason: 'Call an API with the event data', priority: 2 },
    { type: 'slack_message', reason: 'Notify the team about the event', priority: 3 },
  ],
  trigger: [
    { type: 'http_request', reason: 'Call an API', priority: 1 },
    { type: 'set_variable', reason: 'Set up context', priority: 2 },
  ],

  // Actions commonly chain into a transform or another action.
  http_request: [
    { type: 'set_variable', reason: 'Extract a field from the response', priority: 1 },
    { type: 'mapper', reason: 'Map response fields', priority: 2 },
    { type: 'condition', reason: 'Branch on the response', priority: 3 },
  ],
  gmail_send: [
    { type: 'set_variable', reason: 'Record the message ID', priority: 1 },
  ],
  slack_message: [
    { type: 'set_variable', reason: 'Record the message timestamp', priority: 1 },
  ],
  whatsapp_message: [
    { type: 'set_variable', reason: 'Record the message SID', priority: 1 },
  ],
  integration_action: [
    { type: 'set_variable', reason: 'Extract a field from the result', priority: 1 },
    { type: 'condition', reason: 'Branch on the result', priority: 2 },
  ],
  custom_connector: [
    { type: 'mapper', reason: 'Map the connector output', priority: 1 },
    { type: 'set_variable', reason: 'Extract a field', priority: 2 },
  ],
  spreadsheet: [
    { type: 'iterator', reason: 'Go through the rows', priority: 1 },
    { type: 'condition', reason: 'Branch on a row value', priority: 2 },
    { type: 'set_variable', reason: 'Keep a value from the sheet', priority: 3 },
  ],
  zendesk_ticket: [
    { type: 'openai_completion', reason: 'Classify or draft a reply with AI', priority: 1 },
    { type: 'human_approval', reason: 'Approve before updating the ticket', priority: 2 },
    { type: 'slack_message', reason: 'Tell the team', priority: 3 },
  ],
   freshdesk_ticket: [
    { type: 'openai_completion', reason: 'Classify or draft a reply with AI', priority: 1 },
    { type: 'human_approval', reason: 'Approve before updating the ticket', priority: 2 },
    { type: 'slack_message', reason: 'Tell the team', priority: 3 },
  ],
  helpscout_conversation: [
    { type: 'openai_completion', reason: 'Classify or draft a reply with AI', priority: 1 },
    { type: 'human_approval', reason: 'Approve before updating the ticket', priority: 2 },
    { type: 'slack_message', reason: 'Tell the team', priority: 3 },
  ],
  calendar_event: [
    { type: 'gmail_send', reason: 'Send a confirmation email', priority: 1 },
    { type: 'slack_message', reason: 'Tell the team', priority: 2 },
    { type: 'set_variable', reason: 'Keep the event link', priority: 3 },
  ],
  github: [
    { type: 'openai_completion', reason: 'Review the changes with AI', priority: 1 },
    { type: 'human_approval', reason: 'Approve before commenting', priority: 2 },
    { type: 'slack_message', reason: 'Tell the team', priority: 3 },
  ],
  mcp_tool: [
    { type: 'human_approval', reason: 'Gate the next action', priority: 1 },
    { type: 'set_variable', reason: 'Extract from the tool output', priority: 2 },
  ],

  // AI nodes commonly feed a formatter or a human approval.
  ai_agent: [
    { type: 'set_variable', reason: 'Extract the AI response text', priority: 1 },
    { type: 'human_approval', reason: 'Review the AI output before acting', priority: 2 },
    { type: 'slack_message', reason: 'Send the response to a channel', priority: 3 },
  ],
  openai_completion: [
    { type: 'set_variable', reason: 'Extract the completion text', priority: 1 },
    { type: 'human_approval', reason: 'Review the AI output', priority: 2 },
  ],
  rag_query: [
    { type: 'set_variable', reason: 'Extract the answer', priority: 1 },
    { type: 'human_approval', reason: 'Review the retrieved answer', priority: 2 },
  ],

  // Logic nodes commonly branch into actions.
  condition: [
    { type: 'http_request', reason: 'Action on the true branch', priority: 1 },
    { type: 'slack_message', reason: 'Notify on the true branch', priority: 2 },
  ],
  router: [
    { type: 'http_request', reason: 'Primary route action', priority: 1 },
    { type: 'set_variable', reason: 'Set up route context', priority: 2 },
  ],
  merge: [
    { type: 'aggregator', reason: 'Aggregate the merged results', priority: 1 },
  ],
  iterator: [
    { type: 'http_request', reason: 'Call an API per item', priority: 1 },
    { type: 'mapper', reason: 'Map each item', priority: 2 },
  ],
  aggregator: [
    { type: 'set_variable', reason: 'Store the aggregated result', priority: 1 },
    { type: 'slack_message', reason: 'Send the aggregated result', priority: 2 },
  ],
  human_approval: [
    { type: 'http_request', reason: 'Action after approval', priority: 1 },
    { type: 'slack_message', reason: 'Notify after approval', priority: 2 },
  ],

  // Transform nodes commonly chain into another transform or an action.
  set_variable: [
    { type: 'condition', reason: 'Branch on the variable', priority: 1 },
    { type: 'http_request', reason: 'Use the variable in an API call', priority: 2 },
  ],
  transform: [
    { type: 'http_request', reason: 'Action after transform', priority: 1 },
  ],
  formula: [
    { type: 'condition', reason: 'Branch on the formula result', priority: 1 },
  ],
  mapper: [
    { type: 'http_request', reason: 'Action after mapping', priority: 1 },
    { type: 'slack_message', reason: 'Notify with mapped fields', priority: 2 },
  ],
  code: [
    { type: 'set_variable', reason: 'Capture the code output', priority: 1 },
    { type: 'condition', reason: 'Branch on the result', priority: 2 },
  ],
  delay: [
    { type: 'http_request', reason: 'Action after the delay', priority: 1 },
  ],
  sub_workflow: [
    { type: 'set_variable', reason: 'Capture the sub-workflow output', priority: 1 },
  ],
}

/**
 * Compute the next-node suggestions for the currently-selected node.
 * Returns up to `maxSuggestions` (default 3) entries, sorted by priority.
 * Returns an empty array when the selected node has no rules (e.g.
 * unknown or legacy types) — the caller should hide the popover in that
 * case.
 *
 * The suggestions reference node types that exist in the
 * `NODE_CATEGORIES` registry; types that aren't in the registry are
 * filtered out so we never suggest something that can't be added.
 */
export function suggestNextNodes(selectedNode: WorkflowNode | null, maxSuggestions = 3): NextNodeSuggestion[] {
  if (!selectedNode) return []
  const rules = NEXT_NODE_RULES[selectedNode.type]
  if (!rules || rules.length === 0) return []

  // Build the set of valid node types from NODE_CATEGORIES so we never
  // suggest a type that can't be added via the palette.
  const validTypes = new Set<string>()
  for (const category of NODE_CATEGORIES) {
    for (const nt of category.nodeTypes) {
      if (!nt.hidden) validTypes.add(nt.type)
    }
  }

  return rules
    .filter(r => validTypes.has(r.type))
    .slice(0, maxSuggestions)
    .map(r => ({ type: r.type, reason: r.reason, priority: r.priority }))
}

/**
 * List the (selectedType → suggestedType) pairs the rules cover. Used by
 * tests to verify the table is non-empty and the suggested types are all
 * valid.
 */
export function knownNextNodePairs(): Array<{ selectedType: string; suggestedType: string }> {
  const pairs: Array<{ selectedType: string; suggestedType: string }> = []
  for (const [selectedType, suggestions] of Object.entries(NEXT_NODE_RULES)) {
    for (const s of suggestions) pairs.push({ selectedType, suggestedType: s.type })
  }
  return pairs
}
