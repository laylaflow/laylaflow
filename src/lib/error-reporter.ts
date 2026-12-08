/**
 * Vendor-neutral error reporter.
 *
 * Always logs through the existing structured logger (pino with
 * redaction — see src/lib/logger.ts). If `ERROR_WEBHOOK_URL` is set,
 * ALSO POSTs a small redacted JSON event to that URL:
 *
 *   - 3-second timeout
 *   - never throws
 *   - never blocks the caller (fire-and-forget)
 *   - at most 1 report per distinct error fingerprint per minute
 *   - at most 20 reports per minute total
 *   - HTTPS-only, public-IP-only destination (uses safeFetch —
 *     DNS rebinding closed, private IPs rejected)
 *
 * Context is whitelisted: service/route name, org id, workflow id,
 * execution id, error name and message, and the first 15 stack lines
 * (each redacted via the shared redaction util). Request bodies,
 * headers, tokens, credentials and trigger payloads are NEVER
 * included.
 *
 * Strictly additive: a new file. No existing code is modified by
 * this module's existence; the three call sites are wired in
 * separate edits to api-handler.ts, queue-manager.ts and worker.ts.
 */
import { createHash } from 'node:crypto'
import logger from '@/lib/logger'
import { redactSecrets, sanitizeErrorMessage } from '@/lib/redaction'
import { safeFetch } from '@/lib/safe-fetch'

// ─── Limits ────────────────────────────────────────────────────────────
const FINGERPRINT_COOLDOWN_MS = 60_000
const GLOBAL_RATE_LIMIT = 20
const GLOBAL_WINDOW_MS = 60_000
const REQUEST_TIMEOUT_MS = 3_000
const MAX_STACK_LINES = 15
const MAX_ERROR_MESSAGE_CHARS = 1000

// ─── Public API ────────────────────────────────────────────────────────
export interface ErrorReportContext {
  /** Service or route name (e.g. 'api', 'worker:job', 'GET /api/v1/...'). */
  service?: string
  /** Organization id. Whitelisted; never carries secrets. */
  orgId?: string
  /** Workflow id. Whitelisted. */
  workflowId?: string
  /** Execution id. Whitelisted. */
  executionId?: string
}

interface ErrorReportPayload {
  service: string
  orgId?: string
  workflowId?: string
  executionId?: string
  errorName: string
  errorMessage: string
  stack?: string[]
  fingerprint: string
  timestamp: string
}

// ─── Internal state ────────────────────────────────────────────────────
// Per-fingerprint last-sent timestamp. Used to enforce 1/min/fingerprint.
const fingerprintLastSent = new Map<string, number>()
// Rolling global send timestamps. Used to enforce 20/min total.
const globalSentTimestamps: number[] = []
// Cached webhook URL. `undefined` = not yet read; `null` = disabled.
let webhookUrlCache: string | null | undefined = undefined
// In-flight POST counter + resolvers, so tests can deterministically
// wait for all fire-and-forget reports to settle. Tests only —
// production code never awaits this.
let inflightReports = 0
const inflightResolvers: Array<() => void> = []

function getWebhookUrl(): string | null {
  if (webhookUrlCache !== undefined) return webhookUrlCache
  const raw = process.env.ERROR_WEBHOOK_URL
  webhookUrlCache = raw && raw.trim() ? raw.trim() : null
  return webhookUrlCache
}

function fingerprintError(error: Error, context: ErrorReportContext): string {
  // The fingerprint combines the call site (service + workflowId)
  // with the error type and the FIRST caller frame from
  // the stack. Two different error messages from the same call site
  // therefore share a fingerprint (so a flapping error doesn't spam),
  // but two different code paths producing the same message do not
  // (because their first caller frame differs).
  const firstCallerFrame = error.stack?.split('\n')[1]?.trim() || ''
  const key = [
    context.service || '',
    context.workflowId || '',
    error.name || 'Error',
    firstCallerFrame,
  ].join('\u0001')
  return createHash('sha256').update(key).digest('hex').slice(0, 16)
}

function firstNStackLines(stack: string | undefined): string[] | undefined {
  if (!stack) return undefined
  const lines = stack.split('\n').slice(0, MAX_STACK_LINES)
  // Each line is redacted individually so a secret that spans a line
  // boundary is still caught by the same redaction pass used elsewhere
  // in the codebase.
  return lines.map(line => redactSecrets(line))
}

function shouldRateLimit(fingerprint: string, now: number): boolean {
  // Evict expired global timestamps.
  while (globalSentTimestamps.length > 0 && now - globalSentTimestamps[0] >= GLOBAL_WINDOW_MS) {
    globalSentTimestamps.shift()
  }
  if (globalSentTimestamps.length >= GLOBAL_RATE_LIMIT) return true
  // Drop expired cooldown entries so the map cannot grow without bound.
  if (fingerprintLastSent.size > 500) {
    for (const [fp, ts] of fingerprintLastSent) {
      if (now - ts >= FINGERPRINT_COOLDOWN_MS) fingerprintLastSent.delete(fp)
    }
  }
  const lastSent = fingerprintLastSent.get(fingerprint)
  if (lastSent !== undefined && now - lastSent < FINGERPRINT_COOLDOWN_MS) return true
  // Reserve both slots atomically.
  fingerprintLastSent.set(fingerprint, now)
  globalSentTimestamps.push(now)
  return false
}

/**
 * Report an unhandled error to the operator. See module docstring.
 *
 * Always returns synchronously. The webhook POST is fire-and-forget;
 * the caller is never blocked and never receives a rejection from
 * this function.
 */
export function reportError(error: unknown, context: ErrorReportContext = {}): void {
  const err = error instanceof Error ? error : new Error(String(error ?? 'Unknown error'))

  // 1. Always log through the existing structured logger. pino's hooks
  //    already mask credential-like keys; the logger is the source of
  //    truth for the operator's log pipeline.
  logger.error(
    {
      err,
      service: context.service,
      orgId: context.orgId,
      workflowId: context.workflowId,
      executionId: context.executionId,
    },
    'Unhandled error reported',
  )

  // 2. If the webhook is not configured, we are done.
  const url = getWebhookUrl()
  if (!url) return

  // 3. Rate limit by fingerprint AND globally. If either bucket is
  //    full, swallow the report — the log entry above still went out.
  const fp = fingerprintError(err, context)
  if (shouldRateLimit(fp, Date.now())) return

  // 4. Build the redacted payload. Only the allowlisted fields are
  //    included; no request body, headers, tokens, credentials or
  //    trigger payloads ever leave this function.
  const payload: ErrorReportPayload = {
    service: context.service || 'unknown',
    ...(context.orgId ? { orgId: context.orgId } : {}),
    ...(context.workflowId ? { workflowId: context.workflowId } : {}),
    ...(context.executionId ? { executionId: context.executionId } : {}),
    errorName: err.name || 'Error',
    errorMessage: sanitizeErrorMessage(err.message, MAX_ERROR_MESSAGE_CHARS),
    ...(err.stack ? { stack: firstNStackLines(err.stack) } : {}),
    fingerprint: fp,
    timestamp: new Date().toISOString(),
  }

  // 5. Fire-and-forget. Never throws, never blocks.
  void postErrorReport(url, payload, fp)
}

async function postErrorReport(url: string, payload: ErrorReportPayload, fingerprint: string): Promise<void> {
  inflightReports++
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    // Don't keep the process alive just for an error webhook.
    if (timer.unref) timer.unref()
    try {
      await safeFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }
  } catch {
    // Swallow. Never throw, never log at error level — that would
    // recurse through reportError and re-trigger the webhook. A
    // debug-level log lets operators see delivery failures if they
    // raise LOG_LEVEL=debug.
    logger.debug({ fingerprint }, 'Error webhook delivery failed; swallowed')
  } finally {
    inflightReports--
    if (inflightReports === 0) {
      // Resolve all waiters in one batch.
      const waiters = inflightResolvers.splice(0)
      for (const resolve of waiters) resolve()
    }
  }
}

// ─── Test-only helpers ─────────────────────────────────────────────────
// Convention follows src/lib/metrics.ts:resetMetrics — explicit reset
// hooks for tests. The underscore prefix marks these as test-only.

/** Reset all rate-limit state and clear the cached webhook URL. */
export function _resetErrorReporterForTesting(): void {
  fingerprintLastSent.clear()
  globalSentTimestamps.length = 0
  webhookUrlCache = undefined
  // Drop any waiters — they would never resolve because no in-flight
  // report will settle after a reset.
  inflightResolvers.splice(0)
  inflightReports = 0
}

/** Override the cached webhook URL (null disables). */
export function _setWebhookUrlForTesting(url: string | null): void {
  webhookUrlCache = url
}

/** Number of global rate-limit slots currently held in the rolling window. */
export function _globalReportCountForTesting(): number {
  return globalSentTimestamps.length
}

/** Number of distinct fingerprints currently in the cooldown map. */
export function _fingerprintCountForTesting(): number {
  return fingerprintLastSent.size
}

/**
 * Resolve when all in-flight webhook POSTs have settled. Tests use this
 * instead of a fixed `setTimeout` because safeFetch + the mocked fetch
 * resolve at variable times depending on microtask scheduling. Returns
 * immediately when no reports are in flight.
 */
export function _waitForInflightReportsForTesting(): Promise<void> {
  if (inflightReports === 0) return Promise.resolve()
  return new Promise<void>(resolve => {
    inflightResolvers.push(resolve)
  })
}
