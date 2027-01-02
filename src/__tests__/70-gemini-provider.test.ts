import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import dns from 'node:dns'
import { PROVIDER_HOSTS, PROVIDER_TEST_IP } from './provider-test-dns'
import { get as getNodeExecutor } from '@/services/node-executor-registry'
import { estimateAiCostMicrousd } from '@/services/ai-pricing'
import { defaultAiModelId, normalizeAiModelId } from '@/services/ai-models'
import { extractAiUsageDetails, reportedWorkflowAiUsageTokens } from '@/services/ai-budget'
import { loadIntegrationManifest } from '@/services/connector-sdk'

// Provider requests are sent through safeFetch, which resolves the provider host once and
// connects to the validated IP (DNS-rebinding closed). Map the fixed provider hostnames to a
// public documentation IP so no real DNS is contacted and the pinned request URL is
// deterministic (same pattern as 59-url-safety-dns.test.ts).
mock.module('node:dns/promises', () => ({
  lookup: async (host: string) => {
    // Any file's mock may be the last one registered, so every mock pins the shared provider hosts.
    if (PROVIDER_HOSTS.includes(host)) {
      return [{ address: PROVIDER_TEST_IP, family: 4 }]
    }
    // Delegating fallback (same pattern as provider-test-dns.ts): hosts this
    // file does not pin resolve through the real resolver. bun keeps the
    // FIRST dns/promises registration for dynamically imported modules, so a
    // throwing fallback here would poison every later file in the same
    // process (for example the delegation evals in 87).
    return new Promise((resolve, reject) =>
      dns.lookup(host, { all: true, verbatim: true }, (err, addresses) =>
        err ? reject(err) : resolve(addresses as Array<{ address: string; family: number }>)),
    )
  },
}))

const realFetch = globalThis.fetch
let calls: Array<{ url: string; init: RequestInit }> = []
let reply: { status: number; body: unknown } = { status: 200, body: {} }
const saved = { GEMINI_API_KEY: process.env.GEMINI_API_KEY, ALLOW: process.env.ALLOW_PLATFORM_ENV_CREDENTIALS }

beforeEach(() => {
  calls = []
  reply = { status: 200, body: {} }
  delete process.env.ALLOW_PLATFORM_ENV_CREDENTIALS
  process.env.GEMINI_API_KEY = 'platform-gemini-secret'
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init })
    return new Response(JSON.stringify(reply.body), { status: reply.status })
  }) as unknown as typeof fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
  if (saved.GEMINI_API_KEY === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved.GEMINI_API_KEY
  if (saved.ALLOW === undefined) delete process.env.ALLOW_PLATFORM_ENV_CREDENTIALS; else process.env.ALLOW_PLATFORM_ENV_CREDENTIALS = saved.ALLOW
})

const vault = { api_key: 'tenant-gemini-key', __integrationId: 'gemini', __authType: 'api_key' }
const run = (data: Record<string, unknown>, credentialVault: Record<string, unknown> | undefined = vault) =>
  getNodeExecutor('ai_agent')!.execute({
    node: { id: 'n1', type: 'ai_agent', data: { provider: 'gemini', credentialId: 'cred-1', userMessage: 'hello', systemPrompt: 'be brief', ...data } },
    context: {}, credentialVault, executionId: 'exec-1', projectId: 'proj-1',
  } as never)

describe('Gemini pricing', () => {
  it('prices stable models exactly and counts thinking tokens as output', () => {
    const c = estimateAiCostMicrousd({ provider: 'gemini', model: 'gemini-3.5-flash-lite', inputTokens: 1_000_000, outputTokens: 1_000_000 })
    expect(c.costStatus).toBe('priced')
    expect(c.costMicrousd).toBe(2_800_000)
    expect(estimateAiCostMicrousd({ provider: 'gemini', model: 'gemini-3.1-flash-lite', inputTokens: 1_000_000, outputTokens: 0 }).costMicrousd).toBe(250_000)
  })
  it('applies the over-200k prompt tier on Pro and leaves date-dependent models unpriced', () => {
    expect(estimateAiCostMicrousd({ provider: 'gemini', model: 'gemini-3.1-pro-preview', inputTokens: 200_000, outputTokens: 0 }).costMicrousd).toBe(400_000)
    expect(estimateAiCostMicrousd({ provider: 'gemini', model: 'gemini-3.1-pro-preview', inputTokens: 200_001, outputTokens: 0 }).costMicrousd).toBe(800_004)
    for (const m of ['gemini-4-argon', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-unknown']) {
      expect(estimateAiCostMicrousd({ provider: 'gemini', model: m, inputTokens: 10, outputTokens: 10 }).costStatus).toBe('unpriced_model')
    }
  })
  it('does not guess a cost when cached tokens are reported (no cached rate in the catalog)', () => {
    const c = estimateAiCostMicrousd({ provider: 'gemini', model: 'gemini-3.5-flash-lite', inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 50 })
    expect(c.costStatus).toBe('usage_incomplete')
    expect(c.costMicrousd).toBeNull()
  })
})

describe('Gemini model helpers and manifest', () => {
  it('defaults and passthrough', () => {
    expect(defaultAiModelId('gemini')).toBe('gemini-3.5-flash-lite')
    expect(defaultAiModelId('anthropic')).toBe('claude-sonnet-5-5')
    expect(defaultAiModelId(undefined)).toBe('gpt-4o-mini')
    expect(normalizeAiModelId('gemini', ' gemini-3.1-flash-lite ')).toBe('gemini-3.1-flash-lite')
  })
  it('is a credential-only api_key integration with no operations', () => {
    const m = loadIntegrationManifest('gemini')!
    expect(m.authTypes).toEqual(['api_key'])
    expect(m.operations).toHaveLength(0)
  })
})

describe('ai_agent node with provider gemini', () => {
  it('sends the key in a header, never the URL, to the fixed Google host', async () => {
    reply.body = { candidates: [{ content: { parts: [{ text: 'hi there' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 6 } }
    const r = await run({ model: 'gemini-3.5-flash-lite', maxTokens: 100, temperature: 0.2 })
    expect(r.error).toBeUndefined()
    expect(calls).toHaveLength(1)
    // The request is sent to the pinned provider IP; the Google host is preserved in the
    // path, the Host header (and TLS server name), never as a ?key= query parameter.
    expect(new URL(calls[0].url).pathname).toBe('/v1beta/models/gemini-3.5-flash-lite:generateContent')
    expect(new Headers(calls[0].init.headers).get('host')).toBe('generativelanguage.googleapis.com')
    expect(calls[0].url).not.toContain('key=')
    const headers = new Headers(calls[0].init.headers)
    expect(headers.get('x-goog-api-key')).toBe('tenant-gemini-key')
    const body = JSON.parse(String(calls[0].init.body))
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'hello' }] }])
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'be brief' }] })
    expect(body.generationConfig).toEqual({ maxOutputTokens: 100, temperature: 0.2 })
    expect(body.messages).toBeUndefined()
    expect(body.tools).toBeUndefined()
    expect(r.output.response).toBe('hi there')
    expect(r.output.provider).toBe('gemini')
  })

  it('reports usage with thinking tokens as output and feeds budget and cost accounting', async () => {
    reply.body = { candidates: [{ content: { parts: [{ text: 'ok' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 6 } }
    const r = await run({})
    expect(r.output.usage).toMatchObject({ promptTokens: 10, completionTokens: 10, totalTokens: 20, usageReported: true, providerRequestIds: [] })
    // Usage also carries pricing scope; with none configured it is unscoped and never falls back to deployment scope.
    expect(r.output.usage).toMatchObject({ pricingRegion: null, pricingTier: null, pricingRateType: null, allowServerPricingScopeFallback: false })
    expect(reportedWorkflowAiUsageTokens(r.output, 999)).toBe(20)
    const d = extractAiUsageDetails(r.output)
    expect(d.inputTokens).toBe(10)
    expect(d.outputTokens).toBe(10)
  })

  it('captures the provider request ID for budget and invoice attribution', async () => {
    reply.body = { responseId: 'gemini-request-123', candidates: [{ content: { parts: [{ text: 'ok' }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }
    const r = await run({})
    expect(r.output.usage).toMatchObject({ providerRequestIds: ['gemini-request-123'] })
    expect(extractAiUsageDetails(r.output).providerRequestIds).toEqual(['gemini-request-123'])
  })

  it('charges the full reservation when usage is missing', async () => {
    reply.body = { candidates: [{ content: { parts: [{ text: 'ok' }] } }] }
    const r = await run({})
    expect(reportedWorkflowAiUsageTokens(r.output, 777)).toBe(777)
  })

  it('maps blocked prompts to a non-retryable error', async () => {
    reply.body = { promptFeedback: { blockReason: 'SAFETY' } }
    const r = await run({})
    expect(r.error?.code).toBe('AI_CONTENT_BLOCKED')
    expect(r.error?.retryable).toBe(false)
  })

  it('maps provider errors, retrying only 429 and 5xx', async () => {
    reply = { status: 429, body: { error: { code: 429, message: 'quota', status: 'RESOURCE_EXHAUSTED' } } }
    const a = await run({})
    expect(a.error?.code).toBe('AI_API_ERROR')
    expect(a.error?.retryable).toBe(true)
    reply = { status: 400, body: { error: { code: 400, message: 'bad', status: 'INVALID_ARGUMENT' } } }
    const b = await run({})
    expect(b.error?.retryable).toBe(false)
  })

  it('rejects a credential for another integration and never uses the platform key by default', async () => {
    const wrong = await run({}, { api_key: 'sk-openai', __integrationId: 'openai', __authType: 'api_key' })
    expect(wrong.error?.code).toBe('INVALID_AI_CREDENTIAL')
    const none = await getNodeExecutor('ai_agent')!.execute({
      node: { id: 'n1', type: 'ai_agent', data: { provider: 'gemini', userMessage: 'hi' } }, context: {}, executionId: 'e', projectId: 'p',
    } as never)
    expect(none.error?.code).toBe('MISSING_CREDENTIALS')
    expect(calls).toHaveLength(0)
  })

  it('uses GEMINI_API_KEY only when the platform fallback is explicitly enabled', async () => {
    process.env.ALLOW_PLATFORM_ENV_CREDENTIALS = 'true'
    reply.body = { candidates: [{ content: { parts: [{ text: 'ok' }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }
    const r = await getNodeExecutor('ai_agent')!.execute({
      node: { id: 'n1', type: 'ai_agent', data: { provider: 'gemini', userMessage: 'hi' } }, context: {}, executionId: 'e', projectId: 'p',
    } as never)
    expect(r.error).toBeUndefined()
    expect(new Headers(calls[0].init.headers).get('x-goog-api-key')).toBe('platform-gemini-secret')
  })

  it('rejects model IDs that could alter the request path', async () => {
    const r = await run({ model: '../v1/models' })
    expect(r.error?.code).toBe('INVALID_AI_MODEL')
    expect(calls).toHaveLength(0)
  })

  it('does not change OpenAI or Anthropic request shapes', async () => {
    reply.body = { choices: [{ message: { content: 'o' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }
    await run({ provider: 'openai' }, { api_key: 'k', __integrationId: 'openai', __authType: 'api_key' })
    expect(new URL(calls[0].url).pathname).toBe('/v1/chat/completions')
    expect(new Headers(calls[0].init.headers).get('host')).toBe('api.openai.com')
    reply.body = { content: [{ text: 'a' }], usage: { input_tokens: 1, output_tokens: 1 } }
    await run({ provider: 'anthropic' }, { api_key: 'k', __integrationId: 'anthropic', __authType: 'api_key' })
    expect(new URL(calls[1].url).pathname).toBe('/v1/messages')
    expect(new Headers(calls[1].init.headers).get('host')).toBe('api.anthropic.com')
  })
})
