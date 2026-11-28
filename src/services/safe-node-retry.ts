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
 */
export async function runWithSafeRetries<T extends RetryableNodeResult>(options: {
  run: () => Promise<T>
  safeToRetry: boolean
  maxRetries: number
  signal?: AbortSignal
  wait?: (delayMs: number, signal?: AbortSignal) => Promise<void>
}): Promise<SafeNodeRetryResult<T>> {
  const maxRetries = options.safeToRetry && Number.isFinite(options.maxRetries)
    ? Math.max(0, Math.min(3, Math.trunc(options.maxRetries)))
    : 0
  let totalDurationMs = 0
  let retriesPerformed = 0
  const wait = options.wait || sleepBeforeSafeRetry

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
    if (!result.error || result.error.retryable !== true || retriesPerformed >= maxRetries || options.signal?.aborted) {
      return { ...result, durationMs: totalDurationMs, retryCount: retriesPerformed }
    }
    const requestedWait = result.error.retryAfterMs
    const retryDelayMs = typeof requestedWait === 'number' && Number.isFinite(requestedWait)
      ? Math.max(0, Math.min(10 * 60_000, Math.trunc(requestedWait)))
      : Math.min(2000, 250 * (2 ** retriesPerformed))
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
