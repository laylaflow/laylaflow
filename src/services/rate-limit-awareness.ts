/**
 * Per-connector rate-limit awareness.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * Defines per-connector rate limits (requests per second) for the
 * most common APIs that users hit in loops. The Workflow Doctor
 * uses this to warn: "this step sends up to 50 Slack messages one
 * after another, but Slack allows about 1 per second (bursts of 20)
 * — you may get 429 errors." The repeating step is "Run once per
 * item" (the forEach setting); Iterator only reshapes a list.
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

import { FOR_EACH_ALLOWED_TYPES, readForEachSetting } from './for-each'

/** Map node types to connector keys (same as circuit-breaker-overlay). */
const NODE_TYPE_TO_CONNECTOR: Record<string, string> = {
  slack_message: 'slack',
  whatsapp_message: 'twilio',
  integration_action: 'connector',
  zendesk_ticket: 'zendesk',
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

export interface RateLimitWarning {
  connectorKey: string
  requestsPerSecond: number
  burstLimit: number
  message: string
  /** The step that repeats. */
  nodeIds: string[]
}

/**
 * Looks for steps set to "Run once per item" that call a rate-limited service. Items run one
 * after another with no pause, so a list longer than the service's burst limit can hit its
 * limit partway through, and a write step that is refused is not retried. Warns for each such
 * step when its "Most items" setting is above the burst limit.
 *
 * Pure function, used by the Workflow Doctor.
 */
export function analyzeRateLimitRisk(
  definition: { nodes: Array<{ id: string; type: string; data?: Record<string, unknown> }> },
): RateLimitWarning[] {
  const warnings: RateLimitWarning[] = []
  for (const node of definition.nodes) {
    if (!FOR_EACH_ALLOWED_TYPES.has(node.type)) continue
    const setting = readForEachSetting(node.data, node.type)
    if (!setting) continue
    const connectorKey = nodeTypeToConnectorKey(node.type)
    const limit = connectorKey ? getConnectorRateLimit(connectorKey) : null
    if (!connectorKey || !limit || setting.max <= limit.burstLimit) continue
    const name = String(node.data?.label ?? node.type)
    warnings.push({
      connectorKey,
      requestsPerSecond: limit.requestsPerSecond,
      burstLimit: limit.burstLimit,
      nodeIds: [node.id],
      message: `"${name}" runs once per item and can make up to ${setting.max} ${connectorKey} calls one after another. ${connectorKey} allows about ${limit.requestsPerSecond} per second, with bursts of ${limit.burstLimit}, so a long list may get 429 errors partway through. Lower "Most items" to ${limit.burstLimit} or fewer, or split the list.`,
    })
  }
  return warnings
}
