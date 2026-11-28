/**
 * Error raised when an LLM provider request fails. A null status means no
 * response was received; the provider may have accepted and billed the request.
 *
 * afterToolExecution prevents fallback from replaying already-run tools.
 * A missing response is independently unsafe to retry because the provider-side
 * outcome is unknown even when no tool has run.
 */
export class LlmProviderError extends Error {
  readonly status: number | null
  readonly outcomeUnknown: boolean
  afterToolExecution = false

  constructor(message: string, status: number | null) {
    super(message)
    this.name = 'LlmProviderError'
    this.status = status
    this.outcomeUnknown = status === null
  }
}

/**
 * Only failures with an explicit transient HTTP response may fail over.
 * A network failure/timeout has no provider acknowledgement: the request may
 * have executed and incurred spend, so retrying another model risks duplicate
 * charges. Authentication, permission, validation and not-found errors are
 * configuration or request problems and are never papered over.
 */
export function isFallbackEligibleError(error: unknown): boolean {
  if (!(error instanceof LlmProviderError)) return false
  if (error.afterToolExecution || error.outcomeUnknown) return false
  const status = error.status
  return status === 408 || status === 429 || (status !== null && status >= 500 && status <= 599)
}

/** Stable, non-sensitive code recorded in the routing audit trail. */
export function providerErrorCode(error: unknown): string {
  if (error instanceof LlmProviderError) {
    if (error.afterToolExecution) return 'PROVIDER_ERROR_AFTER_TOOLS'
    if (error.outcomeUnknown) return 'PROVIDER_OUTCOME_UNKNOWN'
    if (error.status === 429) return 'PROVIDER_RATE_LIMITED'
    if (error.status !== null && error.status >= 500) return 'PROVIDER_UNAVAILABLE'
    return `PROVIDER_HTTP_${error.status}`
  }
  return 'AGENT_EXECUTION_FAILED'
}
