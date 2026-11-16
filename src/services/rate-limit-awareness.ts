/**
 * Per-connector rate-limit awareness.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * Defines per-connector rate limits (requests per second) for the
 * most common APIs that users hit in loops. The Workflow Doctor
 * uses this to warn: "your workflow has a loop that calls Slack 10
 * times per second, but Slack's rate limit is 1/sec — you'll get
 * 429 errors."
 *
 * The limits are conservative defaults based on published API docs.
 * They are NOT enforced at runtime (the existing circuit breaker +
 * retry policy handle actual 429s); this module is purely advisory —
 * it warns BEFORE the user runs the workflow.
 */

/** Rate limit for a connector (requests per second). */
export interface ConnectorRateLimit {
  /** Connector key (e.g. "slack", "openai", "github"). */
  connectorKey: string
  /** Maximum requests per second. */
  requestsPerSecond: number
  /** Burst limit (max requests in a short window). */
  burstLimit: number
  /** Source of this limit (API docs link or "conservative default"). */
  source: string
}

/** Known rate limits for common APIs. Conservative defaults. */
export const CONNECTOR_RATE_LIMITS: ConnectorRateLimit[] = [
  { connectorKey: 'slack', requestsPerSecond: 1, burstLimit: 20, source: 'https://api.slack.com/docs/rate-limits' },
  { connectorKey: 'openai', requestsPerSecond: 10, burstLimit: 500, source: 'https://platform.openai.com/docs/guides/rate-limits' },
  { connectorKey: 'github', requestsPerSecond: 2, burstLimit: 30, source: 'https://docs.github.com/en/rest/overview/resources-in-the-rest-api#rate-limiting' },
  { connectorKey: 'hubspot', requestsPerSecond: 5, burstLimit: 100, source: 'https://developers.hubspot.com/docs/api-concepts/usage-details' },
  { connectorKey: 'airtable', requestsPerSecond: 5, burstLimit: 50, source: 'https://airtable.com/developers/web/api/rate-limits' },
  { connectorKey: 'notion', requestsPerSecond: 3, burstLimit: 30, source: 'https://developers.notion.com/reference/request-limits' },
  { connectorKey: 'gmail', requestsPerSecond: 15, burstLimit: 250, source: 'https://developers.google.com/gmail/api/guides/limits' },
  { connectorKey: 'google-sheets', requestsPerSecond: 2, burstLimit: 60, source: 'https://developers.google.com/sheets/api/limits' },
  { connectorKey: 'salesforce', requestsPerSecond: 5, burstLimit: 100, source: 'https://developer.salesforce.com/docs/atlas.en-us.salesforce_app_limits_cheatsheet.meta/salesforce_app_limits_cheatsheet/salesforce_app_limits_platform_api.htm' },
  { connectorKey: 'stripe', requestsPerSecond: 25, burstLimit: 500, source: 'https://stripe.com/docs/api/rate_limits' },
  { connectorKey: 'twilio', requestsPerSecond: 10, burstLimit: 100, source: 'https://www.twilio.com/docs/api/rate-limits' },
  { connectorKey: 'zendesk', requestsPerSecond: 5, burstLimit: 70, source: 'https://developer.zendesk.com/api-reference/introduction/rate-limits' },
  { connectorKey: 'jira', requestsPerSecond: 2, burstLimit: 30, source: 'https://developer.atlassian.com/cloud/jira/platform/rate-limiting/' },
  { connectorKey: 'http', requestsPerSecond: 100, burstLimit: 1000, source: 'Conservative default for generic HTTP' },
]

/** Map node types to connector keys (same as circuit-breaker-overlay). */
const NODE_TYPE_TO_CONNECTOR: Record<string, string> = {
  slack_message: 'slack',
  gmail_send: 'gmail',
  http_request: 'http',
  ai_agent: 'openai',
  openai_completion: 'openai',
  rag_query: 'openai',
  custom_connector: 'custom_connector',
  mcp_tool: 'mcp',
}

/** Look up the rate limit for a connector key. Returns null if unknown. */
export function getConnectorRateLimit(connectorKey: string): ConnectorRateLimit | null {
  return CONNECTOR_RATE_LIMITS.find(r => r.connectorKey === connectorKey) ?? null
}

/** Map a FlowPilot node type to its connector key. */
export function nodeTypeToConnectorKey(nodeType: string): string | null {
  return NODE_TYPE_TO_CONNECTOR[nodeType] ?? null
}

/**
 * Analyze a workflow definition for potential rate-limit violations.
 *
 * Looks for `iterator` or `loop` nodes that feed into a side-effect
 * node (slack, gmail, http, etc.) — these are the patterns that
 * generate the most 429 errors. Returns a warning for each
 * connector that might be called in a tight loop.
 *
 * Pure function — used by the Workflow Doctor.
 */
export interface RateLimitWarning {
  connectorKey: string
  requestsPerSecond: number
  message: string
  /** Node IDs in the loop path. */
  nodeIds: string[]
}

export function analyzeRateLimitRisk(
  definition: { nodes: Array<{ id: string; type: string }>; edges: Array<{ source: string; target: string }> },
): RateLimitWarning[] {
  const warnings: RateLimitWarning[] = []

  // Find iterator/loop nodes.
  const loopNodeIds = definition.nodes
    .filter(n => n.type === 'iterator' || n.type === 'loop')
    .map(n => n.id)

  if (loopNodeIds.length === 0) return warnings

  // For each loop node, find its downstream nodes (BFS).
  for (const loopId of loopNodeIds) {
    const downstream = bfsDownstream(loopId, definition.nodes, definition.edges)
    // Check each downstream node for a known rate-limited connector.
    for (const nodeId of downstream) {
      const node = definition.nodes.find(n => n.id === nodeId)
      if (!node) continue
      const connectorKey = nodeTypeToConnectorKey(node.type)
      if (!connectorKey) continue
      const limit = getConnectorRateLimit(connectorKey)
      if (!limit) continue

      // Check if we already warned about this connector.
      if (warnings.some(w => w.connectorKey === connectorKey)) continue

      warnings.push({
        connectorKey,
        requestsPerSecond: limit.requestsPerSecond,
        message: `Node "${nodeId}" (${node.type}) is inside a loop and calls ${connectorKey}, which has a rate limit of ${limit.requestsPerSecond} req/s. If the loop iterates faster than that, you'll get 429 errors. Consider adding a delay node.`,
        nodeIds: [loopId, nodeId],
      })
    }
  }

  return warnings
}

/** BFS from a node through outgoing edges. Returns all downstream node IDs. */
function bfsDownstream(
  startId: string,
  nodes: Array<{ id: string; type: string }>,
  edges: Array<{ source: string; target: string }>,
): string[] {
  const visited = new Set<string>()
  const queue: string[] = [startId]
  const result: string[] = []
  while (queue.length > 0) {
    const current = queue.shift()!
    if (visited.has(current)) continue
    visited.add(current)
    if (current !== startId) result.push(current)
    for (const edge of edges) {
      if (edge.source === current && !visited.has(edge.target)) {
        queue.push(edge.target)
      }
    }
  }
  return result
}
