export interface RetryableNodeResult {
  output: Record<string, unknown>
  error?: { message: string; code?: string; stack?: string; retryable?: boolean; retryAfterMs?: number }
  durationMs: number
}

export type SafeNodeRetryResult<T extends RetryableNodeResult> = T & { retryCount: number }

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
}): Promise<SafeNodeRetryResult<T>> {
  const maxRetries = options.safeToRetry && Number.isFinite(options.maxRetries)
    ? Math.max(0, Math.min(Number.isFinite(options.maxRetriesCeiling) ? Math.max(1, Math.trunc(options.maxRetriesCeiling as number)) : 3, Math.trunc(options.maxRetries)))
    : 0
  let totalDurationMs = 0
  let retriesPerformed = 0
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
    const retryDelayMs = typeof requestedWait === 'number' && Number.isFinite(requestedWait)
      ? Math.max(0, Math.min(10 * 60_000, Math.trunc(requestedWait)))
      : Math.min(backoffCapMs, backoffBaseMs * (2 ** retriesPerformed))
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
