/**
 * Stable connector error-code taxonomy and provider status normalization.
 *
 * Phase 2 work package 2.6 — "Verify pagination, provider rate limits,
 * transient/permanent error normalization, and idempotency"
 * (docs/PHASE_2_ADVANCED_AUTOMATION.md, docs/REMAINING_WORK_ALL_PHASES.md).
 *
 * Today every connector module builds its own ad-hoc error responses
 * (`{ data, error: '<Name> API error <status>' }`) with no stable code and —
 * except Stripe — no retryable flag, so a provider rate limit looks to the
 * platform exactly like a permanent failure: the operation circuit breaker
 * never counts it, safe retries never consider it, and operator surfaces
 * show a bare provider string.
 *
 * This module is the shared normalization step for the single connector
 * choke point (executeOperation in connectors/registry.ts):
 * - `parseRetryAfterHeader` reads a provider `Retry-After` header (seconds
 *   or HTTP-date) into a bounded millisecond wait.
 * - `classifyProviderStatus` maps an HTTP status onto the stable code
 *   taxonomy with its retryability verdict.
 * - `normalizeProviderResponse` enriches an already-built ConnectorResponse
 *   WITHOUT touching anything a connector explicitly set: an existing
 *   `code` or `retryable` flag always wins, `data` is never modified, and
 *   responses that carry no recognizable status pass through unchanged.
 *
 * Retryability follows the platform's fail-closed stance (see the HTTP
 * write ambiguity work): transient statuses (429 Too Many Requests, 408
 * Request Timeout, 502/503/504 gateway failures) are retryable, while 500
 * and every other server error are NOT — a 500 on a write may have applied
 * the change, so auto-retrying it is never safe. A retryable outcome feeds
 * the existing RetryableConnectorError path, which is what makes the
 * operation's circuit breaker count sustained rate limits and open the
 * circuit instead of hammering the provider forever.
 */

import type { ConnectorResponse } from './types'

/** Stable error codes surfaced on ConnectorResponse.code for provider outcomes. */
export const PROVIDER_ERROR_CODES = {
  RATE_LIMITED: 'PROVIDER_RATE_LIMITED',
  TIMEOUT: 'PROVIDER_TIMEOUT',
  UNAVAILABLE: 'PROVIDER_UNAVAILABLE',
  SERVER_ERROR: 'PROVIDER_SERVER_ERROR',
  AUTH: 'PROVIDER_AUTH',
  NOT_FOUND: 'PROVIDER_NOT_FOUND',
  CONFLICT: 'PROVIDER_CONFLICT',
  PAYLOAD_TOO_LARGE: 'PROVIDER_PAYLOAD_TOO_LARGE',
  INVALID_REQUEST: 'PROVIDER_INVALID_REQUEST',
  CLIENT_ERROR: 'PROVIDER_CLIENT_ERROR',
} as const

export type ProviderErrorCode = (typeof PROVIDER_ERROR_CODES)[keyof typeof PROVIDER_ERROR_CODES]

export interface ProviderStatusClassification {
  code: ProviderErrorCode
  retryable: boolean
  /** Wait the provider asked for (Retry-After), bounded; null when unknown. */
  retryAfterMs: number | null
}

/** Upper bound on any Retry-After-derived wait: ten minutes, whatever the provider asks. */
export const MAX_RETRY_AFTER_MS = 10 * 60_000

/**
 * Parse a `Retry-After` header value: an integer of seconds or an HTTP-date.
 * Returns a bounded millisecond wait (never negative, capped at
 * MAX_RETRY_AFTER_MS), or null when the value is absent or unparseable.
 */
export function parseRetryAfterHeader(value: string | null | undefined, nowMs: number = Date.now()): number | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  const trimmed = value.trim()
  // Seconds form.
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10)
    return Math.min(Math.max(seconds, 0) * 1000, MAX_RETRY_AFTER_MS)
  }
  // HTTP-date form: RFC 1123 dates always contain letters (weekday and month
  // names), so anything else — including numeric junk that a permissive
  // Date.parse might accept — is rejected.
  if (!/[A-Za-z]/.test(trimmed)) return null
  const when = Date.parse(trimmed)
  if (!Number.isFinite(when)) return null
  return Math.min(Math.max(when - nowMs, 0), MAX_RETRY_AFTER_MS)
}

/**
 * Classify an HTTP status onto the stable taxonomy. Returns null for
 * statuses that need no special handling (2xx/3xx successes the connector
 * handles in-band and unremarkable non-retryable client errors are still
 * classified — only success ranges return null).
 */
export function classifyProviderStatus(status: number, retryAfterHeader?: string | null, nowMs: number = Date.now()): ProviderStatusClassification | null {
  if (!Number.isSafeInteger(status) || status < 400) return null
  const retryAfterMs = retryAfterHeader !== undefined ? parseRetryAfterHeader(retryAfterHeader, nowMs) : null
  switch (status) {
    case 429:
      return { code: PROVIDER_ERROR_CODES.RATE_LIMITED, retryable: true, retryAfterMs }
    case 408:
      return { code: PROVIDER_ERROR_CODES.TIMEOUT, retryable: true, retryAfterMs }
    case 502:
    case 503:
    case 504:
      return { code: PROVIDER_ERROR_CODES.UNAVAILABLE, retryable: true, retryAfterMs }
    case 401:
    case 403:
      return { code: PROVIDER_ERROR_CODES.AUTH, retryable: false, retryAfterMs }
    case 404:
      return { code: PROVIDER_ERROR_CODES.NOT_FOUND, retryable: false, retryAfterMs }
    case 409:
      return { code: PROVIDER_ERROR_CODES.CONFLICT, retryable: false, retryAfterMs }
    case 413:
      return { code: PROVIDER_ERROR_CODES.PAYLOAD_TOO_LARGE, retryable: false, retryAfterMs }
    case 422:
      return { code: PROVIDER_ERROR_CODES.INVALID_REQUEST, retryable: false, retryAfterMs }
    default:
      if (status >= 500) return { code: PROVIDER_ERROR_CODES.SERVER_ERROR, retryable: false, retryAfterMs }
      return { code: PROVIDER_ERROR_CODES.CLIENT_ERROR, retryable: false, retryAfterMs }
  }
}

/**
 * Fields every connector module spreads into a failure response built from a
 * raw provider Response: it transports the real HTTP status and the parsed,
 * bounded Retry-After wait to the registry choke point, where
 * `normalizeProviderResponse` classifies them — including failures whose
 * message is provider-specific (`GitHub: Not Found`) and would otherwise
 * pass through unclassified. An absent or unparseable header produces no
 * `retryAfterMs` field at all, so a response never claims a wait it was not
 * given.
 */
export function providerStatusFields(status: number, retryAfterHeader?: string | null): { status: number; retryAfterMs?: number } {
  const retryAfterMs = parseRetryAfterHeader(retryAfterHeader)
  return retryAfterMs === null ? { status } : { status, retryAfterMs }
}

/**
 * The uniform failure template every connector module emits
 * (`'<Name> API error <status>'`); the status is the only stable carrier
 * from the connector HTTP call to the registry, because ConnectorResponse
 * does not transport headers or the raw status today.
 */
const PROVIDER_STATUS_IN_MESSAGE = / API error (\d{3})(?:\b|$)/

/**
 * Normalize a connector operation's response at the registry choke point.
 * Enrichment rules, in priority order:
 * - A connector-set `code` wins outright — the response passes through
 *   untouched (Stripe's typed errors, Twilio's provider codes, CIRCUIT_OPEN,
 *   etc.); such modules carry their own retryability verdict.
 * - Otherwise the transported raw `status` is classified — this covers
 *   provider-specific messages (`GitHub: Not Found`) that carry no status
 *   in the text. The uniform `API error <status>` message template is the
 *   fallback for modules that do not transport status yet. An explicitly
 *   set `retryable` flag still wins over the taxonomy verdict.
 * - Anything else (network failures, in-band provider errors on a 200 such
 *   as Slack's `ok: false`, success responses) passes through unchanged.
 */
export function normalizeProviderResponse(response: ConnectorResponse, mayMutate = false): ConnectorResponse {
  if (!response.error) return response

  // A server error on a mutation does not prove that the provider rejected it.
  // Preserve the external-write ledger's in_flight state until an operator reconciles it.
  const responseStatus = typeof response.status === 'number' && Number.isSafeInteger(response.status)
    ? response.status
    : Number(PROVIDER_STATUS_IN_MESSAGE.exec(response.error)?.[1] || 0)
  if (mayMutate && responseStatus >= 500) {
    return {
      ...response,
      code: 'PROVIDER_OUTCOME_UNKNOWN',
      retryable: false,
    }
  }
  if (response.code) return response
  let status: number | null = null
  if (typeof response.status === 'number' && Number.isSafeInteger(response.status)) {
    status = response.status
  } else {
    const match = PROVIDER_STATUS_IN_MESSAGE.exec(response.error)
    if (match) status = Number.parseInt(match[1], 10)
  }
  if (status === null || status < 400) return response
  const classification = classifyProviderStatus(status)
  if (!classification) return response
  return {
    ...response,
    code: classification.code,
    ...(response.retryable === undefined && classification.retryable ? { retryable: true } : {}),
  }
}
