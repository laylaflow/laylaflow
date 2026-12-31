export interface RetryableNodeResult {
  output: Record<string, unknown>
  error?: { message: string; code?: string; stack?: string; retryable?: boolean; retryAfterMs?: number }
  durationMs: number
}

export type SafeNodeRetryResult<T extends RetryableNodeResult> = T & {
  retryCount: number
  /** Set when a retry the policy would still allow was not attempted because waiting for it would exceed the time budget. */
  retryStoppedReason?: 'elapsed_budget'
}

/** Longest a node may spend waiting between retries, in total, before its last error is returned. */
export const DEFAULT_MAX_RETRY_ELAPSED_MS = 120_000
/** Own backoff is spread over [50%, 100%] of the computed wait so synchronized failures do not retry in lockstep. */
const BACKOFF_JITTER_FLOOR = 0.5
/** A provider's Retry-After is never shortened; it is lengthened by up to this fraction so callers do not all wake at once. */
const RETRY_AFTER_JITTER_SPREAD = 0.25

export async function sleepBeforeSafeRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return
  await new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    const onAbort = () => finish()
    const timer = setTimeout(finish, delayMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) finish()
  })
}

/**
 * Generic bounded retry runner. Callers must prove the operation is safe to
 * repeat; this helper deliberately does not infer idempotency from an error.
 *
 * Two optional extensions for the per-node retry policy (node-retry-policy.ts):
 * - `shouldRetry` replaces the default "error.retryable === true" verdict with
 *   a caller-supplied classification, so a write step can retry a provider
 *   rejection (429/408) without retrying an ambiguous outcome.
 * - `backoffBaseMs` / `backoffCapMs` shape the doubling wait; the defaults keep
 *   the original 250ms → 2s curve for read retries. A provider Retry-After
 *   still wins whenever it asks for longer.
 * - `maxRetriesCeiling` raises the built-in three-retry bound for callers that
 *   resolve their own policy (the explicit per-node setting allows up to five);
 *   the default keeps the historic cap.
 */
export async function runWithSafeRetries<T extends RetryableNodeResult>(options: {
  run: () => Promise<T>
  safeToRetry: boolean
  maxRetries: number
  signal?: AbortSignal
  wait?: (delayMs: number, signal?: AbortSignal) => Promise<void>
  shouldRetry?: (error: NonNullable<T['error']>) => boolean
  backoffBaseMs?: number
  backoffCapMs?: number
  maxRetriesCeiling?: number
  /** Total wall-clock time the retries may span (first attempt start to the next attempt start). Default 2 minutes. */
  maxElapsedMs?: number
  /** Test hooks: a [0,1) source and a millisecond clock. */
  random?: () => number
  now?: () => number
}): Promise<SafeNodeRetryResult<T>> {
  const maxRetries = options.safeToRetry && Number.isFinite(options.maxRetries)
    ? Math.max(0, Math.min(Number.isFinite(options.maxRetriesCeiling) ? Math.max(1, Math.trunc(options.maxRetriesCeiling as number)) : 3, Math.trunc(options.maxRetries)))
    : 0
  let totalDurationMs = 0
  let retriesPerformed = 0
  const random = options.random ?? Math.random
  const now = options.now ?? Date.now
  const maxElapsedMs = Number.isFinite(options.maxElapsedMs) ? Math.max(0, Math.trunc(options.maxElapsedMs as number)) : DEFAULT_MAX_RETRY_ELAPSED_MS
  const startedAt = now()
  const wait = options.wait || sleepBeforeSafeRetry
  const backoffBaseMs = Number.isFinite(options.backoffBaseMs) ? Math.max(0, Math.trunc(options.backoffBaseMs as number)) : 250
  const backoffCapMs = Number.isFinite(options.backoffCapMs) ? Math.max(backoffBaseMs, Math.trunc(options.backoffCapMs as number)) : 2000

  for (;;) {
    if (options.signal?.aborted) {
      return {
        output: {},
        error: { message: 'Execution aborted before safe retry completed', code: 'EXECUTION_ABORTED', retryable: false },
        durationMs: totalDurationMs,
        retryCount: retriesPerformed,
      } as SafeNodeRetryResult<T>
    }
    const result = await options.run()
    totalDurationMs += result.durationMs
    const retryVerdict = options.shouldRetry
      ? Boolean(result.error && options.shouldRetry(result.error))
      : Boolean(result.error && result.error.retryable === true)
    if (!result.error || !retryVerdict || retriesPerformed >= maxRetries || options.signal?.aborted) {
      return { ...result, durationMs: totalDurationMs, retryCount: retriesPerformed }
    }
    const requestedWait = result.error.retryAfterMs
    const sample = Math.min(0.999999, Math.max(0, random()))
    const retryDelayMs = typeof requestedWait === 'number' && Number.isFinite(requestedWait)
      ? Math.min(10 * 60_000, Math.trunc(Math.max(0, requestedWait) * (1 + sample * RETRY_AFTER_JITTER_SPREAD)))
      : Math.trunc(Math.min(backoffCapMs, backoffBaseMs * (2 ** retriesPerformed)) * (BACKOFF_JITTER_FLOOR + sample * (1 - BACKOFF_JITTER_FLOOR)))
    // Do not sleep through a budget the next attempt could not use: give the caller the real error now.
    if (now() - startedAt + retryDelayMs > maxElapsedMs) {
      return { ...result, durationMs: totalDurationMs, retryCount: retriesPerformed, retryStoppedReason: 'elapsed_budget' }
    }
    await wait(retryDelayMs, options.signal)
    // Do not count a retry until the next provider attempt will actually start.
    if (options.signal?.aborted) {
      return {
        output: {},
        error: { message: 'Execution aborted before safe retry completed', code: 'EXECUTION_ABORTED', retryable: false },
        durationMs: totalDurationMs,
        retryCount: retriesPerformed,
      } as SafeNodeRetryResult<T>
    }
    retriesPerformed += 1
  }
}
