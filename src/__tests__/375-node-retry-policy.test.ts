import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { classifyNodeErrorRetry, resolveNodeRetryPolicy, type ResolvedNodeRetryPolicy, type RetryableErrorView } from '../services/node-retry-policy'
import { runWithSafeRetries } from '../services/safe-node-retry'

describe('node error retry classification', () => {
  test('provider verdicts that prove the request never ran are rejected', () => {
    expect(classifyNodeErrorRetry({ code: 'PROVIDER_RATE_LIMITED', retryable: false })).toBe('rejected')
    expect(classifyNodeErrorRetry({ code: 'PROVIDER_TIMEOUT', retryable: false })).toBe('rejected')
  })

  test('transient-but-unproven outcomes are ambiguous, with or without a code', () => {
    expect(classifyNodeErrorRetry({ code: 'AI_API_ERROR', retryable: true })).toBe('ambiguous')
    expect(classifyNodeErrorRetry({ code: 'TWILIO_WHATSAPP_500', retryable: true })).toBe('ambiguous')
    expect(classifyNodeErrorRetry({ code: 'PROVIDER_UNAVAILABLE', retryable: true })).toBe('ambiguous')
    expect(classifyNodeErrorRetry({ code: 'PROVIDER_SERVER_ERROR', retryable: false })).toBe('ambiguous')
    expect(classifyNodeErrorRetry({ code: 'TIMEOUT' })).toBe('ambiguous')
    expect(classifyNodeErrorRetry({ code: 'EXECUTION_ERROR' })).toBe('ambiguous')
    expect(classifyNodeErrorRetry({ retryable: true })).toBe('ambiguous')
  })

  test('unknown outcomes and provider verdicts are permanent and never retried', () => {
    // An outcome-unknown failure is blocked from manual replay too; no automatic
    // layer may override it, whatever the retryable flag claims.
    expect(classifyNodeErrorRetry({ code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: true })).toBe('permanent')
    expect(classifyNodeErrorRetry({ code: 'EXECUTION_ABORTED', retryable: true })).toBe('permanent')
    expect(classifyNodeErrorRetry({ code: 'EXECUTION_CANCELLED' })).toBe('permanent')
    expect(classifyNodeErrorRetry({ code: 'PROVIDER_AUTH' })).toBe('permanent')
    expect(classifyNodeErrorRetry({ code: 'GMAIL_API_ERROR', retryable: false })).toBe('permanent')
    expect(classifyNodeErrorRetry({})).toBe('permanent')
    expect(classifyNodeErrorRetry(null)).toBe('permanent')
    expect(classifyNodeErrorRetry(undefined)).toBe('permanent')
  })
})

describe('per-node retry policy resolution', () => {
  const policyFor = (node: { type: string; data: Record<string, unknown> }) => resolveNodeRetryPolicy(node)
  const retries = (policy: ResolvedNodeRetryPolicy, error: RetryableErrorView) => policy.shouldRetry(error)

  test('read-only steps keep the legacy setting, verdict and backoff untouched', () => {
    const read = policyFor({ type: 'http_request', data: { method: 'GET', url: 'https://api.example.com/items' } })
    expect(read.mode).toBe('read')
    expect(read.enabled).toBe(true)
    expect(read.maxRetries).toBe(3)
    expect(read.baseBackoffMs).toBe(250)
    expect(read.backoffCapMs).toBe(2000)
    expect(retries(read, { retryable: true })).toBe(true)
    expect(retries(read, { code: 'PROVIDER_RATE_LIMITED', retryable: false })).toBe(false)
    expect(retries(read, { retryable: false })).toBe(false)

    const tuned = policyFor({ type: 'http_request', data: { method: 'HEAD', url: 'https://api.example.com', maxRetries: 9 } })
    expect(tuned.maxRetries).toBe(3)
    const never = policyFor({ type: 'http_request', data: { method: 'GET', url: 'https://api.example.com', maxRetries: 0 } })
    expect(never.maxRetries).toBe(0)
  })

  test('connector registry reads stay on the legacy path too, including their default of no retries', () => {
    const list = policyFor({ type: 'integration_action', data: { integration: 'slack', operation: 'list_channels' } })
    expect(list.mode).toBe('read')
    expect(list.maxRetries).toBe(0)
  })

  test('a write step retries provider rejections by default and nothing else', () => {
    const post = policyFor({ type: 'http_request', data: { method: 'POST', url: 'https://hooks.example.com/collect' } })
    expect(post.mode).toBe('automatic')
    expect(post.enabled).toBe(true)
    expect(post.maxRetries).toBe(3)
    expect(post.maxRetriesCeiling).toBe(3)
    expect(post.baseBackoffMs).toBe(1000)
    expect(retries(post, { code: 'PROVIDER_RATE_LIMITED' })).toBe(true)
    expect(retries(post, { code: 'PROVIDER_TIMEOUT' })).toBe(true)
    expect(retries(post, { retryable: true })).toBe(false)
    expect(retries(post, { code: 'PROVIDER_UNAVAILABLE' })).toBe(false)
    expect(retries(post, { code: 'TIMEOUT' })).toBe(false)
    expect(retries(post, { code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: true })).toBe(false)
  })

  test('first-party message steps retry a throttled send automatically', () => {
    const slack = policyFor({ type: 'slack_message', data: { channel: 'general', text: 'hi' } })
    expect(slack.mode).toBe('automatic')
    expect(retries(slack, { code: 'PROVIDER_RATE_LIMITED', retryable: true })).toBe(true)
    // A 5xx send verdict stays ambiguous: the message may have been accepted.
    expect(retries(slack, { code: 'TWILIO_WHATSAPP_500', retryable: true })).toBe(false)
    expect(retries(slack, { code: 'SLACK_API_ERROR', retryable: false })).toBe(false)
  })

  test('external transfers (AI, MCP) retry transient outcomes automatically — repeating them costs tokens only', () => {
    const ai = policyFor({ type: 'openai_completion', data: { prompt: 'hi' } })
    expect(ai.mode).toBe('automatic')
    expect(retries(ai, { code: 'AI_API_ERROR', retryable: true })).toBe(true)
    expect(retries(ai, { code: 'PROVIDER_RATE_LIMITED' })).toBe(true)
    expect(retries(ai, { code: 'MISSING_API_KEY', retryable: false })).toBe(false)
    expect(retries(ai, { code: 'AI_CONTENT_BLOCKED', retryable: false })).toBe(false)

    const mcp = policyFor({ type: 'mcp_tool', data: {} })
    expect(mcp.mode).toBe('automatic')
    expect(retries(mcp, { retryable: true })).toBe(true)
  })

  test('the explicit setting retries transient outcomes on writes, with the user bounds', () => {
    const base = { type: 'slack_message', data: { channel: 'general', text: 'hi', retryOnFailure: true } }
    const explicit = policyFor(base)
    expect(explicit.mode).toBe('explicit')
    expect(explicit.maxRetries).toBe(3)
    expect(explicit.maxRetriesCeiling).toBe(5)
    expect(retries(explicit, { retryable: true })).toBe(true)
    expect(retries(explicit, { code: 'PROVIDER_UNAVAILABLE' })).toBe(true)
    expect(retries(explicit, { code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: true })).toBe(false)
    expect(retries(explicit, { code: 'PROVIDER_AUTH' })).toBe(false)

    expect(policyFor({ ...base, data: { ...base.data, retryMaxAttempts: 5 } }).maxRetries).toBe(5)
    expect(policyFor({ ...base, data: { ...base.data, retryMaxAttempts: 99 } }).maxRetries).toBe(5)
    expect(policyFor({ ...base, data: { ...base.data, retryMaxAttempts: 0 } }).maxRetries).toBe(1)
    expect(policyFor({ ...base, data: { ...base.data, retryBackoffMs: 300 } }).baseBackoffMs).toBe(300)
    expect(policyFor({ ...base, data: { ...base.data, retryBackoffMs: 999999 } }).baseBackoffMs).toBe(30000)
  })

  test('an explicit never disables even the automatic layer', () => {
    const never = policyFor({ type: 'slack_message', data: { channel: 'general', retryOnFailure: false } })
    expect(never.mode).toBe('off')
    expect(never.enabled).toBe(false)
    expect(retries(never, { code: 'PROVIDER_RATE_LIMITED' })).toBe(false)
  })

  test('financial and destructive steps refuse the explicit setting and keep only the automatic layer', () => {
    const charge = policyFor({ type: 'http_request', data: { method: 'POST', url: 'https://api.stripe.com/v1/charges', retryOnFailure: true } })
    expect(charge.mode).toBe('locked')
    expect(charge.note).toBeTruthy()
    expect(retries(charge, { code: 'PROVIDER_RATE_LIMITED' })).toBe(true)
    expect(retries(charge, { retryable: true })).toBe(false)

    const remove = policyFor({ type: 'http_request', data: { method: 'DELETE', url: 'https://api.example.com/items/1', retryOnFailure: true } })
    expect(remove.mode).toBe('locked')
    expect(retries(remove, { code: 'PROVIDER_RATE_LIMITED' })).toBe(true)
    expect(retries(remove, { retryable: true })).toBe(false)

    const connector = policyFor({ type: 'integration_action', data: { integration: 'stripe', operation: 'create_charge', retryOnFailure: true } })
    expect(connector.mode).toBe('locked')
  })

  test('steps that manage their own lifecycle, and internal steps, are never retried', () => {
    for (const type of ['sub_workflow', 'human_approval', 'manual_trigger', 'webhook_trigger']) {
      expect(policyFor({ type, data: {} }).mode).toBe('off')
    }
    expect(policyFor({ type: 'formula', data: {} }).mode).toBe('off')
    expect(policyFor({ type: 'code', data: {} }).mode).toBe('off')
  })

  test('legacy action nodes resolve through the same executors they normalize to', () => {
    const read = policyFor({ type: 'action', data: { url: 'https://api.example.com/items', method: 'GET' } })
    expect(read.mode).toBe('read')
    const email = policyFor({ type: 'action', data: { to: 'a@b.com' } })
    expect(email.mode).toBe('automatic')
    expect(retries(email, { code: 'PROVIDER_RATE_LIMITED' })).toBe(true)
    const chat = policyFor({ type: 'action', data: { channel: 'general' } })
    expect(chat.mode).toBe('automatic')
  })
})

describe('the retry runner follows the resolved policy', () => {
  test('a rejected write is retried and reports the attempts', async () => {
    let calls = 0
    const policy = resolveNodeRetryPolicy({ type: 'slack_message', data: { channel: 'general' } })
    const result = await runWithSafeRetries({
      safeToRetry: policy.enabled,
      maxRetries: policy.maxRetries,
      maxRetriesCeiling: policy.maxRetriesCeiling,
      shouldRetry: policy.shouldRetry,
      backoffBaseMs: policy.baseBackoffMs,
      backoffCapMs: policy.backoffCapMs,
      wait: async () => {},
      run: async () => {
        calls += 1
        return calls < 3
          ? { output: {}, error: { message: 'Slack is rate limiting this channel.', code: 'PROVIDER_RATE_LIMITED', retryable: true }, durationMs: 5 }
          : { output: { sent: true }, durationMs: 7 }
      },
    })
    expect(calls).toBe(3)
    expect(result.retryCount).toBe(2)
    expect(result.output.sent).toBe(true)
    expect(result.error).toBeUndefined()
  })

  test('an ambiguous write outcome stops the step under the automatic layer', async () => {
    let calls = 0
    const policy = resolveNodeRetryPolicy({ type: 'http_request', data: { method: 'POST', url: 'https://hooks.example.com' } })
    const result = await runWithSafeRetries({
      safeToRetry: policy.enabled,
      maxRetries: policy.maxRetries,
      shouldRetry: policy.shouldRetry,
      wait: async () => {},
      run: async () => {
        calls += 1
        return { output: {}, error: { message: 'request failed', retryable: true }, durationMs: 1 }
      },
    })
    expect(calls).toBe(1)
    expect(result.retryCount).toBe(0)
    expect(result.error?.retryable).toBe(true)
  })

  test('the explicit layer retries the ambiguous class up to the user bound', async () => {
    let calls = 0
    const policy = resolveNodeRetryPolicy({ type: 'http_request', data: { method: 'POST', url: 'https://hooks.example.com', retryOnFailure: true, retryMaxAttempts: 5 } })
    const result = await runWithSafeRetries({
      safeToRetry: policy.enabled,
      maxRetries: policy.maxRetries,
      maxRetriesCeiling: policy.maxRetriesCeiling,
      shouldRetry: policy.shouldRetry,
      wait: async () => {},
      run: async () => {
        calls += 1
        return { output: {}, error: { message: 'gateway timed out', code: 'PROVIDER_UNAVAILABLE', retryable: true }, durationMs: 1 }
      },
    })
    expect(calls).toBe(6)
    expect(result.retryCount).toBe(5)
    expect(result.error?.code).toBe('PROVIDER_UNAVAILABLE')
  })

  test('the backoff doubles from the configured base, capped, and a Retry-After wins', async () => {
    const delays: number[] = []
    const policy = resolveNodeRetryPolicy({ type: 'slack_message', data: { channel: 'general', retryOnFailure: true, retryMaxAttempts: 4 } })
    await runWithSafeRetries({
      safeToRetry: policy.enabled,
      maxRetries: policy.maxRetries,
      maxRetriesCeiling: policy.maxRetriesCeiling,
      shouldRetry: policy.shouldRetry,
      backoffBaseMs: policy.baseBackoffMs,
      backoffCapMs: policy.backoffCapMs,
      random: () => 0.999999,
      maxElapsedMs: 10 * 60_000,
      wait: async (ms) => { delays.push(ms) },
      run: async () => ({ output: {}, error: { message: 'still throttled', code: 'PROVIDER_RATE_LIMITED', retryable: true }, durationMs: 1 }),
    })
    // Jitter spreads each wait over [50%, 100%] of the doubled backoff; the top of the range is the old curve.
    expect(delays).toEqual([999, 1999, 3999, 7999])

    const providerAsked: number[] = []
    await runWithSafeRetries({
      safeToRetry: true,
      maxRetries: 2,
      random: () => 0,
      maxElapsedMs: 10 * 60_000,
      wait: async (ms) => { providerAsked.push(ms) },
      run: async () => ({ output: {}, error: { message: 'slow down', code: 'PROVIDER_RATE_LIMITED', retryable: true, retryAfterMs: 5000 }, durationMs: 1 }),
    })
    // A provider's Retry-After is never shortened (lengthened only by jitter).
    expect(providerAsked).toEqual([5000, 5000])
  })

  test('stopping after a permanent verdict never burns the budget', async () => {
    let calls = 0
    const policy = resolveNodeRetryPolicy({ type: 'slack_message', data: { channel: 'general', retryOnFailure: true } })
    const result = await runWithSafeRetries({
      safeToRetry: policy.enabled,
      maxRetries: policy.maxRetries,
      maxRetriesCeiling: policy.maxRetriesCeiling,
      shouldRetry: policy.shouldRetry,
      wait: async () => {},
      run: async () => {
        calls += 1
        return { output: {}, error: { message: 'invalid recipient', code: 'PROVIDER_INVALID_REQUEST', retryable: false }, durationMs: 1 }
      },
    })
    expect(calls).toBe(1)
    expect(result.retryCount).toBe(0)
  })
})

describe('the platform ships the pieces that make the policy real', () => {
  test('first-party executors tag throttles with the shared rejected code', () => {
    const integrations = fs.readFileSync('src/services/node-executors/integrations.ts', 'utf8')
    // Slack in-band ratelimited, Twilio 429, Gmail 429 and the custom connector 429.
    expect(integrations.match(/code: 'PROVIDER_RATE_LIMITED'/g)?.length).toBeGreaterThanOrEqual(4)
    expect(integrations).not.toContain("retryable: response.status === 429 || response.status >= 500")
  })

  test('the runner feeds the resolved policy into the retry loop', () => {
    const runner = fs.readFileSync('src/services/execution-node-runner.ts', 'utf8')
    expect(runner).toContain('resolveNodeRetryPolicy(node)')
    expect(runner).toContain('shouldRetry: policy.shouldRetry')
    expect(runner).toContain('maxRetriesCeiling: policy.maxRetriesCeiling')
  })

  test('a still-failing throttled step explains that retries already happened', () => {
    const explainer = fs.readFileSync('src/lib/friendly-error.ts', 'utf8')
    expect(explainer).toContain("'PROVIDER_RATE_LIMITED'")
    expect(explainer).toContain('even after several automatic tries')
  })
})
