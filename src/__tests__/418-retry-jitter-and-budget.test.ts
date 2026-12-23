import { describe, expect, it } from 'bun:test'
import { DEFAULT_MAX_RETRY_ELAPSED_MS, runWithSafeRetries } from '@/services/safe-node-retry'

const failing = (extra: Record<string, unknown> = {}) => async () => ({ output: {}, error: { message: 'busy', code: 'PROVIDER_UNAVAILABLE', retryable: true, ...extra }, durationMs: 1 })

describe('safe retry: jitter and time budget', () => {
  it('spreads own backoff over half to full of the computed wait, so callers do not retry in lockstep', async () => {
    const waits = async (sample: number) => {
      const seen: number[] = []
      await runWithSafeRetries({ safeToRetry: true, maxRetries: 1, backoffBaseMs: 1000, backoffCapMs: 8000, random: () => sample, wait: async ms => { seen.push(ms) }, run: failing() })
      return seen[0]
    }
    expect(await waits(0)).toBe(500)
    expect(await waits(0.5)).toBe(750)
    expect(await waits(0.999999)).toBe(999)
  })

  it('never shortens a provider Retry-After, only lengthens it by up to a quarter', async () => {
    for (const sample of [0, 0.5, 0.999999]) {
      const seen: number[] = []
      await runWithSafeRetries({ safeToRetry: true, maxRetries: 1, random: () => sample, wait: async ms => { seen.push(ms) }, run: failing({ retryAfterMs: 4000 }) })
      expect(seen[0]).toBeGreaterThanOrEqual(4000)
      expect(seen[0]).toBeLessThanOrEqual(5000)
    }
  })

  it('returns the real error instead of sleeping past the time budget, and says why it stopped', async () => {
    let clock = 0
    let calls = 0
    const waited: number[] = []
    const result = await runWithSafeRetries({
      safeToRetry: true, maxRetries: 5, maxElapsedMs: 10_000, now: () => clock, random: () => 0,
      wait: async ms => { waited.push(ms); clock += ms },
      run: async () => { calls += 1; return { output: {}, error: { message: 'rate limited', code: 'PROVIDER_RATE_LIMITED', retryable: true, retryAfterMs: 6000 }, durationMs: 1 } },
    })
    expect(calls).toBe(2)
    expect(waited).toEqual([6000])
    expect(result.retryCount).toBe(1)
    expect(result.retryStoppedReason).toBe('elapsed_budget')
    expect(result.error?.code).toBe('PROVIDER_RATE_LIMITED')
  })

  it('a long Retry-After no longer parks a worker for ten minutes', async () => {
    const waited: number[] = []
    const result = await runWithSafeRetries({ safeToRetry: true, maxRetries: 3, wait: async ms => { waited.push(ms) }, run: failing({ retryAfterMs: 9 * 60_000 }) })
    expect(waited).toEqual([])
    expect(result.retryStoppedReason).toBe('elapsed_budget')
    expect(DEFAULT_MAX_RETRY_ELAPSED_MS).toBe(120_000)
  })

  it('an unsafe (write) step is still never retried', async () => {
    let calls = 0
    await runWithSafeRetries({ safeToRetry: false, maxRetries: 3, wait: async () => {}, run: async () => { calls += 1; return failing()() } })
    expect(calls).toBe(1)
  })
})
