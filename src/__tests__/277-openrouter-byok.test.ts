import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { get as getNodeExecutor } from '@/services/node-executor-registry'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { OPENROUTER_MODEL_PATTERN, WORKFLOW_AI_PROVIDERS } from '@/services/ai-models'
import { mockProviderDns } from './provider-test-dns'

// OpenRouter is bring-your-own-key: the customer's key, the customer's model id, no LaylaFlow key, price or review.
mockProviderDns()

const realFetch = globalThis.fetch
let calls: Array<{ url: string; init: RequestInit }> = []
const saved = { openai: process.env.OPENAI_API_KEY, allow: process.env.ALLOW_PLATFORM_ENV_CREDENTIALS }

beforeEach(() => {
  calls = []
  process.env.OPENAI_API_KEY = 'platform-openai-secret'
  process.env.ALLOW_PLATFORM_ENV_CREDENTIALS = 'true'
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init })
    return new Response(JSON.stringify({ id: 'r1', choices: [{ message: { content: 'hello back' } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }), { status: 200 })
  }) as unknown as typeof fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
  if (saved.openai === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = saved.openai
  if (saved.allow === undefined) delete process.env.ALLOW_PLATFORM_ENV_CREDENTIALS; else process.env.ALLOW_PLATFORM_ENV_CREDENTIALS = saved.allow
})

const vault = { api_key: 'customer-openrouter-key', __integrationId: 'openrouter', __authType: 'api_key' }
const run = (data: Record<string, unknown>, credentialVault: Record<string, unknown> | undefined = vault) =>
  getNodeExecutor('ai_agent')!.execute({
    node: { id: 'n1', type: 'ai_agent', data: { provider: 'openrouter', credentialId: 'cred-1', model: 'vendor/some-model', userMessage: 'hi', ...data } },
    context: {}, credentialVault, executionId: 'exec-1', projectId: 'proj-1',
  } as never)

describe('OpenRouter bring-your-own-key', () => {
  it('is a supported provider and a credential-only integration with API-key auth', () => {
    expect(WORKFLOW_AI_PROVIDERS).toContain('openrouter')
    const entry = loadIntegrationManifest('openrouter')!
    expect(entry.authTypes).toEqual(['api_key'])
    expect(entry.operations).toHaveLength(0)
    expect(entry.name).toContain('your own key')
  })
  it("sends the customer's key and model id to OpenRouter, and records an unpriced model", async () => {
    const result = await run({})
    expect(result.error).toBeUndefined()
    expect(calls).toHaveLength(1)
    expect(new URL(calls[0].url).pathname).toBe('/api/v1/chat/completions')
    expect(new Headers(calls[0].init.headers).get('authorization')).toBe('Bearer customer-openrouter-key')
    expect(JSON.parse(String(calls[0].init.body)).model).toBe('vendor/some-model')
    expect(result.output).toMatchObject({ response: 'hello back', provider: 'openrouter', model: 'vendor/some-model' })
  })
  it("never sends LaylaFlow's own keys, even with the platform fallback enabled", async () => {
    const none = await getNodeExecutor('ai_agent')!.execute({
      node: { id: 'n1', type: 'ai_agent', data: { provider: 'openrouter', model: 'vendor/some-model', userMessage: 'hi' } }, context: { OPENAI_API_KEY: 'ctx-openai' }, executionId: 'e', projectId: 'p',
    } as never)
    expect(none.error?.code).toBe('MISSING_CREDENTIALS')
    expect(calls).toHaveLength(0)
  })
  it('refuses another integration credential', async () => {
    const wrong = await run({}, { api_key: 'sk-openai', __integrationId: 'openai', __authType: 'api_key' })
    expect(wrong.error?.code).toBe('INVALID_AI_CREDENTIAL')
    expect(calls).toHaveLength(0)
  })
  it('needs a model id, and refuses an odd one before any request', async () => {
    for (const model of ['', '   ', '../../etc', 'a b', 'x'.repeat(200), 'vendor/model?x=1']) {
      const r = await run({ model })
      expect(r.error?.code).toBe('INVALID_AI_MODEL')
    }
    expect(calls).toHaveLength(0)
    for (const ok of ['vendor/model-name', 'vendor/model:free', 'a.b/c_d-1.5']) expect(OPENROUTER_MODEL_PATTERN.test(ok)).toBe(true)
  })
  it('ignores tiers and the cheaper-model test switch: the model is the customer own', async () => {
    const r = await getNodeExecutor('ai_agent')!.execute({
      node: { id: 'n1', type: 'ai_agent', data: { provider: 'openrouter', credentialId: 'c', model: 'vendor/some-model', userMessage: 'hi', modelTier: 'fast' } },
      context: { triggerData: { __laylaflow_test_models: true } }, credentialVault: vault, executionId: 'e', projectId: 'p', orgId: 'org-a',
    } as never)
    expect(r.error).toBeUndefined()
    const sent = calls.find(call => new URL(call.url).pathname === '/api/v1/chat/completions')!
    expect(JSON.parse(String(sent.init.body)).model).toBe('vendor/some-model')
  })
  it('shows the "you manage this" notice, has no platform-key option, and offers no tier', () => {
    const panel = readFileSync('src/components/canvas/property-panel.tsx', 'utf8')
    expect(panel).toContain('data-testid="openrouter-notice"')
    expect(panel).toContain('does not review, price or monitor OpenRouter models')
    expect(panel).toContain("serverDefault={provider !== 'openrouter'}")
    expect(panel).toContain("provider === 'openrouter' ? null : <ModelTierField")
  })
})
