/**
 * Error raised when an LLM provider request fails. `status` is the provider's
 * HTTP status, or null when no response was received (network failure/timeout).
 *
 * `afterToolExecution` is set by the agent loop when the failure happened after
 * at least one tool call already ran. Re-running such a request on another
 * model would repeat those tool calls (including approval proposals), so it is
 * never eligible for automatic fallback.
 */
export class LlmProviderError extends Error {
  readonly status: number | null
  afterToolExecution = false

  constructor(message: string, status: number | null) {
    super(message)
    this.name = 'LlmProviderError'
    this.status = status
  }
}

/**
 * Only transient provider-side failures justify trying another model:
 * no response, timeout (408), rate limit (429) and 5xx. Authentication,
 * permission, validation and not-found errors are configuration or request
 * problems that a different model must not silently paper over.
 */
export function isFallbackEligibleError(error: unknown): boolean {
  if (!(error instanceof LlmProviderError)) return false
  if (error.afterToolExecution) return false
  const status = error.status
  return status === null || status === 408 || status === 429 || (status >= 500 && status <= 599)
}

/** Stable, non-sensitive code recorded in the routing audit trail. */
export function providerErrorCode(error: unknown): string {
  if (error instanceof LlmProviderError) {
    if (error.afterToolExecution) return 'PROVIDER_ERROR_AFTER_TOOLS'
    if (error.status === null) return 'PROVIDER_UNREACHABLE'
    if (error.status === 429) return 'PROVIDER_RATE_LIMITED'
    if (error.status >= 500) return 'PROVIDER_UNAVAILABLE'
    return `PROVIDER_HTTP_${error.status}`
  }
  return 'AGENT_EXECUTION_FAILED'
}
