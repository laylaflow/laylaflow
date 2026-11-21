import { describe, expect, test } from 'bun:test'
import {
  MAX_ROUTE_ATTEMPTS, RouteExhaustedError, describeRouteRefusal, planModelRoute, runWithModelRoute,
  type AiModelPolicy, type RoutePlan,
} from '@/services/ai-routing'
import { LlmProviderError, isFallbackEligibleError, providerErrorCode } from '@/services/llm-provider-error'
import { AiModelPolicyInputSchema, normalizeAiModelPolicy } from '@/services/ai-model-policy'

const policy = (overrides: Partial<AiModelPolicy> = {}): AiModelPolicy => ({
  allowedModels: null, fallbackEnabled: false, fallbackModels: [], maxCostPerRequestMicrousd: null, ...overrides,
})
const plan = (input: { provider?: string; model?: string; policy: AiModelPolicy | null; creds?: string[]; inputTokens?: number; outputTokens?: number }) =>
  planModelRoute({
    primary: { provider: input.provider ?? 'openai', model: input.model ?? 'gpt-6.1-sol' },
    estimatedInputTokens: input.inputTokens ?? 1000,
    maxOutputTokens: input.outputTokens ?? 1000,
    policy: input.policy,
    hasCredential: (provider) => (input.creds ?? ['openai', 'anthropic']).includes(provider),
  })
const parse = (input: unknown) => normalizeAiModelPolicy(AiModelPolicyInputSchema.parse(input))
const keys = (p: RoutePlan) => p.candidates.map(c => `${c.provider}:${c.model}:${c.role}`)

describe('planModelRoute', () => {
  test('with no policy the requested model is used as-is, even an unpriced one, and never falls back', () => {
    expect(keys(plan({ policy: null }))).toEqual(['openai:gpt-6.1-sol:primary'])
    const custom = plan({ model: 'custom-deployment', policy: null })
    expect(keys(custom)).toEqual(['openai:custom-deployment:primary'])
    expect(custom.candidates[0].estimatedCostMicrousd).toBeNull()
  })

  test('a model outside the allowlist is refused, never silently rerouted', () => {
    const result = plan({ policy: policy({ allowedModels: ['openai:gpt-4o-mini'], fallbackEnabled: true, fallbackModels: ['openai:gpt-4o-mini'] }) })
    expect(result.candidates).toEqual([])
    expect(result.rejected[0]).toMatchObject({ role: 'primary', reason: 'not_allowed' })
    expect(describeRouteRefusal(result).code).toBe('AI_MODEL_NOT_ALLOWED')
  })

  test('an empty allowlist forbids every model', () => {
    expect(plan({ policy: policy({ allowedModels: [] }) }).candidates).toEqual([])
  })

  test('legacy model ids are normalized before the allowlist check', () => {
    const result = plan({ model: 'gpt-4-turbo', policy: policy({ allowedModels: ['openai:gpt-4o'] }) })
    expect(keys(result)).toEqual(['openai:gpt-4o:primary'])
  })

  test('fallback only happens when enabled, and only to listed models in order', () => {
    const base = { fallbackModels: ['openai:gpt-6-luna', 'openai:gpt-6-astra'] }
    expect(keys(plan({ policy: policy({ ...base, fallbackEnabled: false }) }))).toEqual(['openai:gpt-6.1-sol:primary'])
    expect(keys(plan({ policy: policy({ ...base, fallbackEnabled: true }) }))).toEqual([
      'openai:gpt-6.1-sol:primary', 'openai:gpt-6-luna:fallback', 'openai:gpt-6-astra:fallback',
    ])
  })

  test('the primary is never repeated as its own fallback and attempts are capped', () => {
    const many = plan({ policy: policy({
      fallbackEnabled: true,
      fallbackModels: ['openai:gpt-6.1-sol', 'openai:gpt-6-luna', 'openai:gpt-6-astra', 'openai:gpt-4o-mini', 'openai:gpt-6-luna'],
    }) })
    expect(many.candidates.length).toBe(MAX_ROUTE_ATTEMPTS)
    expect(keys(many)[0]).toBe('openai:gpt-6.1-sol:primary')
    expect(new Set(keys(many)).size).toBe(many.candidates.length)
  })

  test('a fallback must be priced: an unknown model is never a fallback target', () => {
    const result = plan({ policy: policy({ fallbackEnabled: true, fallbackModels: ['openai:custom-deployment'] }) })
    expect(keys(result)).toEqual(['openai:gpt-6.1-sol:primary'])
    expect(result.rejected).toContainEqual({ provider: 'openai', model: 'custom-deployment', role: 'fallback', reason: 'unpriced' })
  })

  test('a fallback outside the allowlist is dropped even if the stored policy lists it', () => {
    const result = plan({ policy: policy({ allowedModels: ['openai:gpt-6.1-sol'], fallbackEnabled: true, fallbackModels: ['openai:gpt-6-luna'] }) })
    expect(keys(result)).toEqual(['openai:gpt-6.1-sol:primary'])
    expect(result.rejected[0].reason).toBe('not_allowed')
  })

  test('a fallback on a provider without a credential is dropped (the key is never sent elsewhere)', () => {
    const result = plan({ creds: ['openai'], policy: policy({ fallbackEnabled: true, fallbackModels: ['openai:gpt-4o-mini'] }) })
    expect(keys(result)).toEqual(['openai:gpt-6.1-sol:primary', 'openai:gpt-4o-mini:fallback'])
    const none = plan({ creds: [], policy: policy({ fallbackEnabled: true, fallbackModels: ['openai:gpt-4o-mini'] }) })
    expect(none.candidates).toEqual([])
    expect(none.rejected[0]).toMatchObject({ provider: 'openai', reason: 'no_credential' })
  })

  test('a per-request cost ceiling refuses an over-ceiling primary and drops over-ceiling fallbacks', () => {
    const tight = plan({ inputTokens: 100_000, outputTokens: 50_000, policy: policy({ maxCostPerRequestMicrousd: 1_000 }) })
    expect(tight.candidates).toEqual([])
    expect(describeRouteRefusal(tight).code).toBe('AI_MODEL_OVER_COST_CEILING')

    const fb = plan({
      inputTokens: 1000, outputTokens: 1000,
      policy: policy({ maxCostPerRequestMicrousd: 15_000, fallbackEnabled: true, fallbackModels: ['openai:gpt-6-astra', 'openai:gpt-6-luna'] }),
    })
    expect(keys(fb)).toEqual(['openai:gpt-6.1-sol:primary', 'openai:gpt-6-luna:fallback'])
    expect(fb.rejected).toContainEqual({ provider: 'openai', model: 'gpt-6-astra', role: 'fallback', reason: 'over_cost_ceiling' })
  })

  test('with a cost ceiling an unpriced primary is refused because its spend cannot be bounded', () => {
    const result = plan({ model: 'custom-deployment', policy: policy({ maxCostPerRequestMicrousd: 1_000_000 }) })
    expect(result.candidates).toEqual([])
    expect(describeRouteRefusal(result).code).toBe('AI_MODEL_UNPRICED')
  })

  test('unknown providers are invalid, not routable', () => {
    const result = plan({ provider: 'evil', model: 'x', creds: ['evil'], policy: policy() })
    expect(result.candidates).toEqual([])
    expect(describeRouteRefusal(result).code).toBe('AI_MODEL_INVALID')
  })

  test('only OpenAI and Anthropic can ever be routed: Gemini and local are refused as primary and dropped as fallback', () => {
    for (const [provider, model] of [['gemini', 'gemini-3.5-flash-lite'], ['local', 'llama3.1']]) {
      const primary = plan({ provider, model, creds: [provider, 'openai'], policy: policy() })
      expect(primary.candidates).toEqual([])
      expect(primary.rejected[0]).toMatchObject({ provider, role: 'primary', reason: 'provider_not_permitted' })
      expect(describeRouteRefusal(primary).code).toBe('AI_MODEL_PROVIDER_NOT_PERMITTED')
      // Even with no policy at all the primary check does not apply (no routing), but a policy may never list them as fallback.
      const fb = plan({ creds: [provider, 'openai'], policy: policy({ fallbackEnabled: true, fallbackModels: [`${provider}:${model}`, 'openai:gpt-6-luna'] }) })
      expect(keys(fb)).toEqual(['openai:gpt-6.1-sol:primary', 'openai:gpt-6-luna:fallback'])
      expect(fb.rejected).toContainEqual(expect.objectContaining({ provider, role: 'fallback', reason: 'provider_not_permitted' }))
    }
  })

  test('OpenAI and Anthropic can both be primary and fallback, each needing its own credential', () => {
    const both = policy({ fallbackEnabled: true, fallbackModels: ['anthropic:claude-haiku-5-5', 'openai:gpt-6-luna'] })
    expect(keys(plan({ policy: both }))).toEqual(['openai:gpt-6.1-sol:primary', 'anthropic:claude-haiku-5-5:fallback', 'openai:gpt-6-luna:fallback'])
    const onlyAnthropic = plan({ provider: 'anthropic', model: 'claude-sonnet-5-5', creds: ['anthropic'], policy: both })
    expect(keys(onlyAnthropic)).toEqual(['anthropic:claude-sonnet-5-5:primary', 'anthropic:claude-haiku-5-5:fallback'])
    expect(onlyAnthropic.rejected).toContainEqual(expect.objectContaining({ provider: 'openai', reason: 'no_credential' }))
    expect(parse({ allowedModels: ['anthropic:claude-sonnet-5-5', 'openai:gpt-6-luna'], fallbackEnabled: false, fallbackModels: [] })).toHaveProperty('policy')
  })

  test('a policy cannot be saved with a Gemini or local model', () => {
    for (const entry of ['gemini:gemini-3.5-flash-lite', 'local:llama3.1']) {
      const allowed = parse({ allowedModels: [entry], fallbackEnabled: false, fallbackModels: [] })
      expect('error' in allowed && allowed.error).toMatch(/only supports openai:<model> and anthropic:<model>/)
      const fallback = parse({ allowedModels: null, fallbackEnabled: true, fallbackModels: [entry] })
      expect('error' in fallback && fallback.error).toMatch(/only supports openai:<model> and anthropic:<model>/)
    }
  })

  test('a missing primary credential is reported as such', () => {
    const result = plan({ creds: [], policy: policy() })
    expect(describeRouteRefusal(result).code).toBe('AI_MODEL_NO_CREDENTIAL')
  })
})

describe('fallback eligibility', () => {
  test('only transient provider failures are eligible', () => {
    for (const status of [408, 429, 500, 502, 503, 529]) expect(isFallbackEligibleError(new LlmProviderError('x', status))).toBe(true)
    expect(isFallbackEligibleError(new LlmProviderError('network timeout', null))).toBe(false)
    for (const status of [400, 401, 403, 404, 413, 422]) expect(isFallbackEligibleError(new LlmProviderError('x', status))).toBe(false)
  })

  test('untyped errors, limits and failures after a tool ran are never eligible', () => {
    expect(isFallbackEligibleError(new Error('Agent exceeded maximum iterations'))).toBe(false)
    expect(isFallbackEligibleError('boom')).toBe(false)
    const afterTool = new LlmProviderError('x', 503)
    afterTool.afterToolExecution = true
    expect(isFallbackEligibleError(afterTool)).toBe(false)
  })

  test('audit codes are stable and carry no provider message', () => {
    expect(providerErrorCode(new LlmProviderError('secret sk-123', 503))).toBe('PROVIDER_UNAVAILABLE')
    expect(providerErrorCode(new LlmProviderError('secret', 429))).toBe('PROVIDER_RATE_LIMITED')
    expect(providerErrorCode(new LlmProviderError('secret', null))).toBe('PROVIDER_OUTCOME_UNKNOWN')
    expect(providerErrorCode(new LlmProviderError('secret', 401))).toBe('PROVIDER_HTTP_401')
    expect(providerErrorCode(new Error('secret'))).toBe('AGENT_EXECUTION_FAILED')
    const afterTool = new LlmProviderError('secret', 500)
    afterTool.afterToolExecution = true
    expect(providerErrorCode(afterTool)).toBe('PROVIDER_ERROR_AFTER_TOOLS')
  })
})

describe('runWithModelRoute', () => {
  const threeModels = () => plan({ policy: policy({ fallbackEnabled: true, fallbackModels: ['openai:gpt-6-luna', 'openai:gpt-6-astra'] }) })

  function harness(opts: { fail?: Record<number, unknown>; refuseBudgetAt?: number; finalizeThrows?: boolean } = {}) {
    const log: string[] = []
    return {
      log,
      run: () => runWithModelRoute({
        plan: threeModels(),
        reserve: async (_c, i) => { log.push(`reserve${i}`); return opts.refuseBudgetAt !== i },
        finalizeFailed: async (_c, i) => { log.push(`finalize${i}`); if (opts.finalizeThrows) throw new Error('db down') },
        attempt: async (c, i) => { log.push(`attempt${i}`); if (opts.fail && i in opts.fail) throw opts.fail[i]; return `ok:${c.model}` },
      }),
    }
  }

  test('budget is reserved before every attempt, in order', async () => {
    const h = harness({ fail: { 0: new LlmProviderError('x', 503), 1: new LlmProviderError('x', 429) } })
    const result = await h.run()
    expect(h.log).toEqual(['reserve0', 'attempt0', 'finalize0', 'reserve1', 'attempt1', 'finalize1', 'reserve2', 'attempt2'])
    expect(result.result).toBe('ok:gpt-6-astra')
    expect(result.usedIndex).toBe(2)
    expect(result.attempts.map(a => a.outcome)).toEqual(['failed', 'failed', 'succeeded'])
    expect(result.attempts.map(a => a.code)).toEqual(['PROVIDER_UNAVAILABLE', 'PROVIDER_RATE_LIMITED', undefined])
  })

  test('a successful primary reserves once and never touches a fallback', async () => {
    const h = harness()
    const result = await h.run()
    expect(h.log).toEqual(['reserve0', 'attempt0'])
    expect(result.used.role).toBe('primary')
  })

  test('a request with no provider response is not replayed on a fallback model', async () => {
    const h = harness({ fail: { 0: new LlmProviderError('network timeout', null) } })
    const error = await h.run().catch(e => e)
    expect(error).toBeInstanceOf(RouteExhaustedError)
    expect(error.attempts).toHaveLength(1)
    expect(error.attempts[0].code).toBe('PROVIDER_OUTCOME_UNKNOWN')
    expect(h.log).toEqual(['reserve0', 'attempt0', 'finalize0'])
  })

  test('the settlement hook receives the original provider error for billing policy', async () => {
    const failure = new LlmProviderError('network timeout', null)
    let received: unknown
    await runWithModelRoute({
      plan: threeModels(), reserve: async () => true,
      attempt: async () => { throw failure },
      finalizeFailed: async (_candidate, _index, error) => { received = error },
    }).catch(() => undefined)
    expect(received).toBe(failure)
  })

  test('an authentication failure is not papered over by another model', async () => {
    const h = harness({ fail: { 0: new LlmProviderError('bad key', 401) } })
    const error = await h.run().catch(e => e)
    expect(error).toBeInstanceOf(RouteExhaustedError)
    expect(h.log).toEqual(['reserve0', 'attempt0', 'finalize0'])
    expect(error.attempts).toHaveLength(1)
  })

  test('a failure after a tool already ran does not fall back (no repeated tool calls)', async () => {
    const failure = new LlmProviderError('x', 503)
    failure.afterToolExecution = true
    const h = harness({ fail: { 0: failure } })
    const error = await h.run().catch(e => e)
    expect(error).toBeInstanceOf(RouteExhaustedError)
    expect(h.log).toEqual(['reserve0', 'attempt0', 'finalize0'])
    expect(error.attempts[0].code).toBe('PROVIDER_ERROR_AFTER_TOOLS')
  })

  test('an agent limit error (not a provider error) does not fall back', async () => {
    const h = harness({ fail: { 0: new Error('Agent exceeded maximum iterations') } })
    expect(await h.run().catch(e => e)).toBeInstanceOf(RouteExhaustedError)
    expect(h.log).toEqual(['reserve0', 'attempt0', 'finalize0'])
  })

  test('when budget refuses a fallback, nothing is attempted and the earlier attempt is settled', async () => {
    const h = harness({ fail: { 0: new LlmProviderError('x', 503) }, refuseBudgetAt: 1 })
    const error = await h.run().catch(e => e)
    expect(error).toBeInstanceOf(RouteExhaustedError)
    expect(error.budgetBlocked).toBe(true)
    expect(h.log).toEqual(['reserve0', 'attempt0', 'finalize0', 'reserve1'])
    expect(error.attempts.map((a: { outcome: string }) => a.outcome)).toEqual(['failed', 'skipped_budget'])
  })

  test('when every permitted model fails, the run fails after the capped number of attempts', async () => {
    const transient = new LlmProviderError('x', 503)
    const h = harness({ fail: { 0: transient, 1: transient, 2: transient } })
    const error = await h.run().catch(e => e)
    expect(error).toBeInstanceOf(RouteExhaustedError)
    expect(error.cause).toBe(transient)
    expect(h.log.filter(l => l.startsWith('reserve'))).toHaveLength(MAX_ROUTE_ATTEMPTS)
    expect(h.log.filter(l => l.startsWith('finalize'))).toHaveLength(MAX_ROUTE_ATTEMPTS)
  })

  test('a settlement failure never masks the model failure or blocks the fallback', async () => {
    const h = harness({ fail: { 0: new LlmProviderError('x', 503) }, finalizeThrows: true })
    const result = await h.run()
    expect(result.usedIndex).toBe(1)
  })

  test('a reservation that throws (budget unavailable) stops the run before any provider call', async () => {
    const log: string[] = []
    const error = await runWithModelRoute({
      plan: threeModels(),
      reserve: async () => { throw new Error('AI usage budget is unavailable') },
      finalizeFailed: async () => { log.push('finalize') },
      attempt: async () => { log.push('attempt'); return 'x' },
    }).catch(e => e)
    expect(error.message).toBe('AI usage budget is unavailable')
    expect(log).toEqual([])
  })
})

describe('policy validation (what an admin may save)', () => {

  test('accepts a coherent policy and normalizes legacy ids and duplicates', () => {
    const result = parse({
      allowedModels: ['openai:gpt-4-turbo', 'openai:gpt-4o-mini'], fallbackEnabled: true,
      fallbackModels: ['openai:gpt-4o-mini', 'openai:gpt-4o-mini'], maxCostPerRequestMicrousd: 50_000,
    })
    expect(result).toEqual({ policy: {
      allowedModels: ['openai:gpt-4o', 'openai:gpt-4o-mini'], fallbackEnabled: true,
      fallbackModels: ['openai:gpt-4o-mini'], maxCostPerRequestMicrousd: 50_000, allowedEmbeddingModels: null,
    } })
  })

  test.each([
    ['fallback models without enabling fallback', { allowedModels: null, fallbackEnabled: false, fallbackModels: ['openai:gpt-6-luna'] }, /not enabled/],
    ['fallback enabled with nothing to fall back to', { allowedModels: null, fallbackEnabled: true, fallbackModels: [] }, /at least one fallback/],
    ['fallback outside the allowlist', { allowedModels: ['openai:gpt-6.1-sol'], fallbackEnabled: true, fallbackModels: ['openai:gpt-6-luna'] }, /must also be in the allowed list/],
    ['unpriced fallback', { allowedModels: null, fallbackEnabled: true, fallbackModels: ['openai:custom-deployment'] }, /no known price/],
    ['fallback without LaylaFlow tool support', { allowedModels: null, fallbackEnabled: true, fallbackModels: ['openai:gpt-6-astra'] }, /cannot run agent tools/],
    ['unknown provider', { allowedModels: ['evil:model'], fallbackEnabled: false, fallbackModels: [] }, /provider:model/],
    ['malformed entry', { allowedModels: ['just-a-name'], fallbackEnabled: false, fallbackModels: [] }, /provider:model/],
    ['control characters in a model id', { allowedModels: ['openai:gpt\n4'], fallbackEnabled: false, fallbackModels: [] }, /invalid characters/],
  ])('rejects %s', (_name, input, message) => {
    const result = parse(input)
    expect('error' in result && result.error).toMatch(message)
  })

  test('the schema rejects unknown fields, oversize lists and bad ceilings', () => {
    expect(AiModelPolicyInputSchema.safeParse({ allowedModels: null, fallbackEnabled: false, extra: 1 }).success).toBe(false)
    expect(AiModelPolicyInputSchema.safeParse({ allowedModels: Array.from({ length: 51 }, (_, i) => `openai:m${i}`), fallbackEnabled: false }).success).toBe(false)
    expect(AiModelPolicyInputSchema.safeParse({ allowedModels: null, fallbackEnabled: false, maxCostPerRequestMicrousd: 0 }).success).toBe(false)
    expect(AiModelPolicyInputSchema.safeParse({ allowedModels: null, fallbackEnabled: false, maxCostPerRequestMicrousd: 1.5 }).success).toBe(false)
  })
})
