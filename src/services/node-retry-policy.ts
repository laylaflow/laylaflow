/**
 * Per-node retry policy — decides, for one workflow step, whether a failed
 * attempt is tried again automatically, and under which verdicts.
 *
 * The platform's fail-closed stance (see connectors/provider-error.ts and
 * the HTTP write ambiguity work in node-executors/http.ts) separates three
 * kinds of step failure:
 *
 *   'rejected'  — the provider refused the request before processing it.
 *                 Only two outcomes prove this: HTTP 429 (rate limited) and
 *                 HTTP 408 (the server gave up waiting for the complete
 *                 request). Both are set by normalizeProviderResponse as
 *                 PROVIDER_RATE_LIMITED / PROVIDER_TIMEOUT, and first-party
 *                 executors tag the same code for their in-band equivalents
 *                 (Slack `ratelimited`, provider 429 bodies). Retrying is
 *                 safe for every step, writes included: the request provably
 *                 never ran.
 *   'ambiguous' — something transient happened that cannot prove the
 *                 provider did not apply the change: 5xx, a node timeout,
 *                 a thrown transport error, or an executor that marked the
 *                 error retryable. Retrying a WRITE on this class can repeat
 *                 a side effect (a message sent twice, a charge captured
 *                 twice), so it is gated behind the explicit per-node
 *                 setting. External transfers (AI, MCP) never mutate
 *                 provider state — a repeated call only costs tokens — so
 *                 the automatic layer retries this class for them.
 *   'permanent' — the provider answered with a verdict (auth, not found,
 *                 invalid request, conflict, payload too large), or the
 *                 outcome is unknown (PROVIDER_OUTCOME_UNKNOWN — the manual
 *                 "run again from this step" gate blocks those too). Never
 *                 retried, not even by the explicit setting.
 *
 * The user-facing setting lives on the step's data, written by the property
 * panel:
 *   retryOnFailure     true / false / absent — absent keeps the automatic
 *                      layer; false turns every retry off; true opts the
 *                      step into retrying the ambiguous class too.
 *   retryMaxAttempts   1..5 retries when retryOnFailure is true (default 3)
 *   retryBackoffMs     base wait between attempts, 100..30000 (default 1000)
 *                      — each attempt doubles it, capped at 30s; a provider
 *                      Retry-After always wins when it asks for longer.
 *
 * Read-only steps keep their legacy behavior untouched (maxRetries field,
 * any retryable error, 250ms doubling backoff): the setting they already
 * expose in the panel keeps meaning exactly what it meant before.
 */

import { classifyNodeSideEffect, type NodeSideEffect } from './workflow-side-effects'

/** Provider verdicts that prove the request never ran. Auto-safe for every step. */
export const NODE_RETRY_REJECTED_CODES: ReadonlySet<string> = new Set([
  'PROVIDER_RATE_LIMITED',
  'PROVIDER_TIMEOUT',
])

/** Transient-but-unproven verdicts. Writes retry these only with the explicit setting. */
export const NODE_RETRY_AMBIGUOUS_CODES: ReadonlySet<string> = new Set([
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_SERVER_ERROR',
  'TIMEOUT',
  'EXECUTION_ERROR',
])

/**
 * Verdicts that never justify another attempt: the outcome is unknown (the
 * request may have applied), the run was cancelled, or a config-level gate
 * already refused. The explicit setting cannot override these — the same
 * rule that blocks a manual replay of an outcome-unknown step.
 */
export const NODE_RETRY_NEVER_CODES: ReadonlySet<string> = new Set([
  'PROVIDER_OUTCOME_UNKNOWN',
  'SEND_ALREADY_ATTEMPTED',
  'SEND_GUARD_UNAVAILABLE',
  'EXECUTION_ABORTED',
  'EXECUTION_CANCELLED',
])

export type NodeErrorRetryClass = 'rejected' | 'ambiguous' | 'permanent'

export interface RetryableErrorView {
  code?: string
  retryable?: boolean
}

/** Which of the three failure kinds an error belongs to, from its code and retryable verdict. */
export function classifyNodeErrorRetry(error: RetryableErrorView | undefined | null): NodeErrorRetryClass {
  if (!error) return 'permanent'
  if (typeof error.code === 'string' && NODE_RETRY_REJECTED_CODES.has(error.code)) return 'rejected'
  if (NODE_RETRY_NEVER_CODES.has(String(error.code || ''))) return 'permanent'
  if (error.retryable === true) return 'ambiguous'
  if (typeof error.code === 'string' && NODE_RETRY_AMBIGUOUS_CODES.has(error.code)) return 'ambiguous'
  return 'permanent'
}

export type NodeRetryMode =
  | 'read'       // legacy read-only behavior: maxRetries field, any retryable error
  | 'automatic'  // default for provider steps: only provably-rejected outcomes (transfers also transient)
  | 'explicit'   // user opted in: transient outcomes retry too
  | 'locked'     // financial or destructive: the explicit setting is refused, automatic layer only
  | 'off'        // no retry at all (internal steps, lifecycle-managed steps, or explicit false)

export interface ResolvedNodeRetryPolicy {
  /** false — the runner performs exactly one attempt. */
  enabled: boolean
  maxRetries: number
  /** The runner's built-in three-retry bound, raised for the explicit setting (up to five). */
  maxRetriesCeiling: number
  /** Which errors justify the next attempt. */
  shouldRetry: (error: RetryableErrorView | undefined | null) => boolean
  /** First backoff wait when the provider did not ask for one (each attempt doubles). */
  baseBackoffMs: number
  /** Ceiling for the doubling backoff. A provider Retry-After can exceed it. */
  backoffCapMs: number
  /** Why the policy looks the way it does — surfaced by the property panel. */
  mode: NodeRetryMode
  note?: string
}

/** Steps that manage their own run lifecycle; a retry here would start a nested run or un-pause a human gate. */
export const NODE_RETRY_EXCLUDED_TYPES: ReadonlySet<string> = new Set([
  'sub_workflow',
  'human_approval',
  'trigger',
  'manual_trigger',
  'schedule_trigger',
  'webhook_trigger',
  'conversation_trigger',
  'event_trigger',
])

const PROVIDER_RETRY_BASE_MS = 1000
const PROVIDER_RETRY_CAP_MS = 30_000
const PROVIDER_RETRY_DEFAULT_ATTEMPTS = 3
const PROVIDER_RETRY_MAX_ATTEMPTS = 5
const PROVIDER_RETRY_MIN_BACKOFF_MS = 100

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

const rejectedOnly = (error: RetryableErrorView | undefined | null) => classifyNodeErrorRetry(error) === 'rejected'
const notPermanent = (error: RetryableErrorView | undefined | null) => classifyNodeErrorRetry(error) !== 'permanent'
const rejectedOrTransferTransient = (effect: NodeSideEffect['effect']) => (error: RetryableErrorView | undefined | null) => {
  const kind = classifyNodeErrorRetry(error)
  return kind === 'rejected' || (kind === 'ambiguous' && effect === 'external_transfer')
}

const off = (note?: string): ResolvedNodeRetryPolicy => ({
  enabled: false,
  maxRetries: 0,
  maxRetriesCeiling: PROVIDER_RETRY_DEFAULT_ATTEMPTS,
  shouldRetry: () => false,
  baseBackoffMs: PROVIDER_RETRY_BASE_MS,
  backoffCapMs: PROVIDER_RETRY_CAP_MS,
  mode: 'off',
  note,
})

/** The legacy action node types normalize to the same executors inside the runner. */
function nodeForClassification(node: { type: string; data: Record<string, unknown> }): { id: string; type: string; data: Record<string, unknown> } {
  if (node.type !== 'action') return { id: '', type: node.type, data: node.data }
  if (typeof node.data.url === 'string' && node.data.url) return { id: '', type: 'http_request', data: node.data }
  if (node.data.to !== undefined) return { id: '', type: 'gmail_send', data: node.data }
  if (node.data.channel !== undefined) return { id: '', type: 'slack_message', data: node.data }
  return { id: '', type: node.type, data: node.data }
}

/** True for an HTTP read (legacy `action` nodes included) — the legacy read-only retry setting applies. */
function isHttpReadNode(node: { type: string; data: Record<string, unknown> }): boolean {
  return (node.type === 'http_request' || (node.type === 'action' && typeof node.data.url === 'string'))
    && ['GET', 'HEAD', 'OPTIONS'].includes(String(node.data.method || node.data.httpMethod || 'GET').toUpperCase())
}

/**
 * Resolve the retry policy of one step. Pure: reads the step's data and its
 * side-effect classification, touches nothing else. Callers feed the result
 * straight into runWithSafeRetries.
 */
export function resolveNodeRetryPolicy(node: { type: string; data: Record<string, unknown> }): ResolvedNodeRetryPolicy {
  const sideEffect = classifyNodeSideEffect(nodeForClassification(node))

  // Reads keep their legacy setting and shape: same field, same verdict, same backoff.
  // Every read-only step is included — HTTP reads and connector registry reads alike —
  // so the "Try again first" select they already see keeps meaning exactly what it meant.
  // The defaults match the old runner bit for bit: HTTP reads start at 3, every other
  // read at 0, and a junk value counts as 0.
  if (isHttpReadNode(node) || sideEffect.effect === 'external_read') {
    const configured = Number(node.data.maxRetries ?? node.data.max_retries ?? (isHttpReadNode(node) ? 3 : 0))
    return {
      enabled: true,
      maxRetries: Number.isFinite(configured) ? Math.max(0, Math.min(3, Math.trunc(configured))) : 0,
      maxRetriesCeiling: 3,
      shouldRetry: (error) => error?.retryable === true,
      baseBackoffMs: 250,
      backoffCapMs: 2000,
      mode: 'read',
    }
  }

  if (NODE_RETRY_EXCLUDED_TYPES.has(node.type)) {
    return off('This step manages its own run lifecycle, so a retry is never started for it.')
  }

  // Internal steps (formula, code, branches, storage) fail deterministically —
  // repeating them reproduces the same error and only delays the run.
  if (sideEffect.effect === 'none') {
    return off('This step runs inside LaylaFlow and fails the same way every time, so it is never retried automatically.')
  }

  // Money movement and deletions refuse the explicit setting outright — the
  // same fail-closed rule the manual replay gate applies. A throttled request
  // still tries again: the provider provably never ran it.
  if (sideEffect.financial || sideEffect.destructive) {
    return {
      enabled: true,
      maxRetries: PROVIDER_RETRY_DEFAULT_ATTEMPTS,
      maxRetriesCeiling: PROVIDER_RETRY_DEFAULT_ATTEMPTS,
      shouldRetry: rejectedOnly,
      baseBackoffMs: PROVIDER_RETRY_BASE_MS,
      backoffCapMs: PROVIDER_RETRY_CAP_MS,
      mode: 'locked',
      note: 'Money movement and deletions are never retried on an uncertain failure — the provider may have already applied the change. A provider throttle (rate limit, request timeout) still tries again, because there the request provably never ran.',
    }
  }

  if (node.data.retryOnFailure === false) {
    return off('This step never repeats automatically, even when the provider only throttled it.')
  }

  if (node.data.retryOnFailure === true) {
    return {
      enabled: true,
      maxRetries: clampInt(node.data.retryMaxAttempts, 1, PROVIDER_RETRY_MAX_ATTEMPTS, PROVIDER_RETRY_DEFAULT_ATTEMPTS),
      maxRetriesCeiling: PROVIDER_RETRY_MAX_ATTEMPTS,
      shouldRetry: notPermanent,
      baseBackoffMs: clampInt(node.data.retryBackoffMs, PROVIDER_RETRY_MIN_BACKOFF_MS, PROVIDER_RETRY_CAP_MS, PROVIDER_RETRY_BASE_MS),
      backoffCapMs: PROVIDER_RETRY_CAP_MS,
      mode: 'explicit',
    }
  }

  return {
    enabled: true,
    maxRetries: PROVIDER_RETRY_DEFAULT_ATTEMPTS,
    maxRetriesCeiling: PROVIDER_RETRY_DEFAULT_ATTEMPTS,
    shouldRetry: rejectedOrTransferTransient(sideEffect.effect),
    baseBackoffMs: PROVIDER_RETRY_BASE_MS,
    backoffCapMs: PROVIDER_RETRY_CAP_MS,
    mode: 'automatic',
  }
}
