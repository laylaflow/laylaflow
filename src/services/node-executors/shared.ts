import crypto from 'node:crypto'

// Helpers shared by several node-executor categories.

/**
 * Workflow nodes may only use the PLATFORM's own provider keys (SLACK_BOT_TOKEN,
 * OPENAI_API_KEY, ANTHROPIC_API_KEY) when the operator explicitly opts in with
 * ALLOW_PLATFORM_ENV_CREDENTIALS=true. In a multi-tenant deployment, falling back
 * to those keys would let any tenant post to the operator's Slack workspace and
 * spend the operator's AI quota just by leaving the credential field empty.
 * Self-hosted single-company installs can enable it.
 */
export function platformCredentialsAllowed(): boolean {
  return process.env.ALLOW_PLATFORM_ENV_CREDENTIALS === 'true'
}

/** Stable identity for one logical action within an execution. This does not
 * make a provider idempotent by itself; the provider must honor the supplied
 * key or expose a reconciliation API. */
export function stableActionKey(executionId: string | undefined, nodeId: string, provider: string): string | undefined {
  if (!executionId || !nodeId) return undefined
  return crypto.createHash('sha256').update(`flowpilot-action:v1:${provider}:${executionId}:${nodeId}`).digest('hex').slice(0, 48)
}

export function providerRequestIds(data: Record<string, unknown>, response: Response): string[] {
  const values = [data.id, data.responseId, response.headers.get('x-request-id'), response.headers.get('request-id'), response.headers.get('x-goog-request-id')]
  return [...new Set(values.filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\u0000-\u001f\u007f]/.test(value)))].slice(0, 5)
}
