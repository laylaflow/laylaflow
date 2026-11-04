import { describe, expect, test } from 'bun:test'
import { runWithSafeRetries } from '../services/safe-node-retry'

describe('safe workflow node retry policy', () => {
  test('retries a retryable safe read and reports attempt count plus cumulative duration', async () => {
    let calls = 0
    const result = await runWithSafeRetries({
      safeToRetry: true,
      maxRetries: 3,
      wait: async () => {},
      run: async () => {
        calls += 1
        return calls < 3
          ? { output: {}, error: { message: 'temporary upstream failure', code: 'UPSTREAM_503', retryable: true }, durationMs: 10 }
          : { output: { ok: true }, durationMs: 7 }
      },
    })
    expect(calls).toBe(3)
    expect(result.retryCount).toBe(2)
    expect(result.durationMs).toBe(27)
    expect(result.output.ok).toBe(true)
    expect(result.error).toBeUndefined()
  })

  test('never retries operations the caller has not proven safe', async () => {
    let calls = 0
    const result = await runWithSafeRetries({
      safeToRetry: false,
      maxRetries: 3,
      wait: async () => {},
      run: async () => {
        calls += 1
        return { output: {}, error: { message: 'ambiguous provider outcome', retryable: true }, durationMs: 5 }
      },
    })
    expect(calls).toBe(1)
    expect(result.retryCount).toBe(0)
    expect(result.error?.message).toBe('ambiguous provider outcome')
  })

  test('caps retry count and stops after a non-retryable error', async () => {
    let calls = 0
    const result = await runWithSafeRetries({
      safeToRetry: true,
      maxRetries: 99,
      wait: async () => {},
      run: async () => {
        calls += 1
        return { output: {}, error: { message: 'invalid request', retryable: false }, durationMs: 2 }
      },
    })
    expect(calls).toBe(1)
    expect(result.retryCount).toBe(0)
  })

  test('does not retry after cancellation', async () => {
    const controller = new AbortController()
    let calls = 0
    const result = await runWithSafeRetries({
      safeToRetry: true,
      maxRetries: 3,
      signal: controller.signal,
      wait: async () => { controller.abort() },
      run: async () => {
        calls += 1
        return { output: {}, error: { message: 'temporary error', retryable: true }, durationMs: 1 }
      },
    })
    expect(calls).toBe(1)
    expect(result.retryCount).toBe(0)
    expect(result.error?.code).toBe('EXECUTION_ABORTED')
  })
})
