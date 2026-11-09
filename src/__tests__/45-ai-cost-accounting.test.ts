import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { AI_PRICING_CATALOG_VERSION, estimateAiCostMicrousd } from '@/services/ai-pricing'
import { normalizeAiModelId } from '@/services/ai-models'
import { extractAiUsageDetails } from '@/services/ai-budget'

const root = process.cwd()

describe('versioned AI USD cost accounting', () => {

test('extracts and prices explicit OpenAI cache-write lifetime dimensions', () => {
  const usage = extractAiUsageDetails({ usage: {
    prompt_tokens: 1000,
    completion_tokens: 1000,
    cache_write_30m_input_tokens: 100,
    cache_write_12h_input_tokens: 100,
    usageReported: true,
  } })
  expect(usage.cacheWrite30mInputTokens).toBe(100)
  expect(usage.cacheWrite12hInputTokens).toBe(100)
  const cost = estimateAiCostMicrousd({
    provider: 'openai', model: 'gpt-6-luna', inputTokens: 1000, outputTokens: 1000,
    cacheWrite30mInputTokens: usage.cacheWrite30mInputTokens,
    cacheWrite12hInputTokens: usage.cacheWrite12hInputTokens,
  })
  expect(cost.costStatus).toBe('priced')
  expect(cost.costMicrousd).toBe(613)
})

  test('calculates integer micro-USD from reported input/output tokens', () => {
    const cost = estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-4o-mini', inputTokens: 1000, outputTokens: 1000 })
    expect(cost.costStatus).toBe('priced')
    expect(cost.costMicrousd).toBe(750)
    expect(cost.pricingVersion).toBe(AI_PRICING_CATALOG_VERSION)
  })

  test('prices provider cache reads and cache writes only when exact rates are available', () => {
    const openai = estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-luna', inputTokens: 1000, outputTokens: 1000, cacheReadInputTokens: 400 })
    expect(openai.costStatus).toBe('priced')
    expect(openai.costMicrousd).toBe(564)
    expect(estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-luna', inputTokens: 272001, outputTokens: 1000, cacheReadInputTokens: 1000 }).costMicrousd).toBe(54971)
    expect(estimateAiCostMicrousd({ provider: 'anthropic', model: 'claude-haiku-5-5', inputTokens: 100001, outputTokens: 1000, cacheReadInputTokens: 100 }).costMicrousd).toBe(52506)
    const anthropic = estimateAiCostMicrousd({ provider: 'anthropic', model: 'claude-sonnet-5-5', inputTokens: 1000, outputTokens: 1000, cacheReadInputTokens: 200, cacheWrite5mInputTokens: 100, cacheWrite1hInputTokens: 50 })
    expect(anthropic.costStatus).toBe('priced')
    expect(anthropic.costMicrousd).toBe(12470)
    const opus = estimateAiCostMicrousd({ provider: 'anthropic', model: 'claude-opus-5-5', inputTokens: 100, outputTokens: 100, cacheReadInputTokens: 100 })
    expect(opus.costStatus).toBe('priced')
    expect(opus.costMicrousd).toBe(2420)
    expect(estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-4o-mini', inputTokens: 1000, outputTokens: 1000, cacheReadInputTokens: 100 }).costStatus).toBe('usage_incomplete')
  })

  test('prices current OpenAI flagship models and long-context thresholds from the standard catalog', () => {
    for (const [model, expectedShort, expectedLong] of [
      ['gpt-6-astra', 60000, 5515020],
      ['gpt-6.1-sol', 12000, 1103004],
      ['gpt-6.1-terra', 6000, 551502],
    ] as const) {
      const short = estimateAiCostMicrousd({ provider: 'openai', model, inputTokens: 1000, outputTokens: 1000 })
      expect(short.costStatus).toBe('priced')
      expect(short.costMicrousd).toBe(expectedShort)
      const long = estimateAiCostMicrousd({ provider: 'openai', model, inputTokens: 272001, outputTokens: 1000 })
      expect(long.costStatus).toBe('priced')
      expect(long.costMicrousd).toBe(expectedLong)
    }
  })

  test('prices OpenAI 30-minute and 12-hour cache writes separately, including long context', () => {
    const short30m = estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-astra', inputTokens: 1000, outputTokens: 0, cacheWrite30mInputTokens: 1000 })
    const short12h = estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-astra', inputTokens: 1000, outputTokens: 0, cacheWrite12hInputTokens: 1000 })
    const long30m = estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-astra', inputTokens: 272001, outputTokens: 0, cacheWrite30mInputTokens: 272001 })
    const long12h = estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-astra', inputTokens: 272001, outputTokens: 0, cacheWrite12hInputTokens: 272001 })
    expect([short30m.costMicrousd, short12h.costMicrousd, long30m.costMicrousd, long12h.costMicrousd]).toEqual([12500, 25000, 6800025, 13600050])
    expect([short30m.costStatus, short12h.costStatus, long30m.costStatus, long12h.costStatus]).toEqual(['priced', 'priced', 'priced', 'priced'])
    expect(estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-astra', inputTokens: 1000, outputTokens: 0, cacheWrite30mInputTokens: 1001 }).costStatus).toBe('usage_incomplete')
    expect(estimateAiCostMicrousd({ provider: 'anthropic', model: 'claude-sonnet-5-5', inputTokens: 1000, outputTokens: 0, cacheWrite30mInputTokens: 10 }).costStatus).toBe('usage_incomplete')
  })

  test('rejects OpenAI cache token totals beyond prompt tokens without floating-point overflow', () => {
    const result = estimateAiCostMicrousd({
      provider: 'openai',
      model: 'gpt-6-astra',
      inputTokens: Number.MAX_SAFE_INTEGER,
      outputTokens: 0,
      cacheReadInputTokens: Number.MAX_SAFE_INTEGER,
      cacheWrite30mInputTokens: 1,
    })
    expect(result.costStatus).toBe('usage_incomplete')
    expect(result.costMicrousd).toBeNull()
  })

  test('requires an exact Anthropic cache-write lifetime breakdown before pricing usage', () => {
    const complete = extractAiUsageDetails({
      usage: {
        input_tokens: 1000,
        output_tokens: 100,
        cache_creation_input_tokens: 300,
        cache_creation: {
          ephemeral_5m_input_tokens: 200,
          ephemeral_1h_input_tokens: 100,
        },
      },
    })
    expect(complete.usageReported).toBeUndefined()
    expect(complete.cacheWrite5mInputTokens).toBe(200)
    expect(complete.cacheWrite1hInputTokens).toBe(100)

    const incomplete = extractAiUsageDetails({
      usage: {
        input_tokens: 1000,
        output_tokens: 100,
        cache_creation_input_tokens: 300,
        cache_creation: {
          ephemeral_5m_input_tokens: 200,
          ephemeral_1h_input_tokens: 99,
        },
      },
    })
    expect(incomplete.usageReported).toBe(false)
  })

  test('uses exact decimal arithmetic for fractional cache rates and rounds only once', () => {
    const cost = estimateAiCostMicrousd({
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 10,
    })
    // 10 × $0.30 per million tokens = exactly 3 micro-USD.
    // Binary floating-point previously represented the catalog rate as
    // 0.30000000000000004 and rounded this result up to 4.
    expect(cost.costStatus).toBe('priced')
    expect(cost.costMicrousd).toBe(3)
  })

  test('adds RAG embedding usage at the embedding model rate', () => {
    const cost = estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-4o-mini', inputTokens: 1000, outputTokens: 1000, embeddingModel: 'text-embedding-3-small', embeddingTokens: 1000 })
    expect(cost.costStatus).toBe('priced')
    expect(cost.costMicrousd).toBe(770)
  })

  test('never fabricates a cost for unknown models or incomplete token splits', () => {
    expect(estimateAiCostMicrousd({ provider: 'openai', model: 'custom-deployment', inputTokens: 1000, outputTokens: 1000 }).costStatus).toBe('unpriced_model')
    expect(estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-4o-mini', inputTokens: null, outputTokens: 1000 }).costStatus).toBe('usage_incomplete')
    expect(estimateAiCostMicrousd({ provider: 'local', model: 'llama3.1', inputTokens: 1000, outputTokens: 1000 }).costMicrousd).toBeNull()
    expect(estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-4o-mini', inputTokens: 0, outputTokens: 0 }).costMicrousd).toBe(0)
  })

  test('cost finalization is atomic and preserves explicit unpriced states', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0041_ai_cost_accounting.sql'), 'utf8')
    const cacheMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0042_ai_cache_cost_accounting.sql'), 'utf8')
    expect(migration).toContain('create or replace function public.finalize_ai_run_cost')
    expect(migration).toContain("p_cost_status <> 'priced' and p_estimated_cost_microusd is not null")
    expect(migration).toContain("p_cost_status = 'priced' and p_estimated_cost_microusd is null")
    expect(migration).toContain("where run_id = p_run_id and org_id = p_org_id and status = 'reserved'")
    const service = fs.readFileSync(path.join(root, 'src/services/ai-budget.ts'), 'utf8')
    expect(service).toContain("rpc('finalize_ai_run_cost_v2'")
    expect(cacheMigration).toContain('cache_read_input_tokens')
    expect(cacheMigration).toContain('finalize_ai_run_cost_v2')
    expect(service).toContain('estimateAiCostMicrousd')
  })


  test('retired model IDs normalize to supported replacements before provider calls', () => {
    expect(normalizeAiModelId('anthropic', 'claude-sonnet-4-20250514')).toBe('claude-sonnet-5-5')
    expect(normalizeAiModelId('anthropic', 'claude-3-haiku-20240307')).toBe('claude-haiku-5-5')
    expect(normalizeAiModelId('openai', 'gpt-4-turbo')).toBe('gpt-4o')
    const orchestrator = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
    expect(orchestrator).toContain('normalizeAiModelId(provider, config.model)')
  })

  test('knowledge-base ingestion and connector AI operations reserve budget before provider execution', () => {
    const knowledgeRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/knowledge-base/route.ts'), 'utf8')
    expect(knowledgeRoute.indexOf('reserveAiRunBudget(')).toBeLessThan(knowledgeRoute.indexOf('ingestKnowledgeBaseDocument('))
    const manager = fs.readFileSync(path.join(root, 'src/services/integration-manager.ts'), 'utf8')
    const nodeExecutors = fs.readFileSync(path.join(root, 'src/services/node-executor-registry.ts'), 'utf8')
    expect(manager).toContain('getMeteredAiOperation')
    expect(manager).toContain('AI_BUDGET_CONTEXT_REQUIRED')
    expect(manager.indexOf('reserveAiRunBudget(')).toBeLessThan(manager.indexOf('const result = await executeOperation('))
    expect(manager).toContain("operation === 'chat_completion'")
    expect(manager).toContain("operation === 'message'")
    expect(manager).toContain("operation === 'embedding'")
    expect(manager).toContain('providerRequestIds: [...new Set(providerRequestIds)]')
    expect(nodeExecutors).toContain('providerRequestIds: providerRequestIds(data, response)')
    expect(nodeExecutors).toContain('executeCustomConnectorAiAware')
    expect(nodeExecutors).toContain('const openAiEmbedding =')
    expect(nodeExecutors).toContain("url.hostname === 'api.openai.com' ? 'openai' : 'custom'")
    expect(nodeExecutors).toContain('spec.provider === \'local\'')
    expect(nodeExecutors).toContain('AI_DAILY_BUDGET_EXCEEDED')
    expect(nodeExecutors.indexOf('reserveAiRunBudget(orgId, runId, spec.requestedTokens')).toBeLessThan(nodeExecutors.indexOf("const result = await customConnectorFetch(target, requestInit, spec.provider === 'local')"))
  })

  test('Gemini generateContent custom connector requests are metered before outbound execution', () => {
    const nodeExecutors = fs.readFileSync(path.join(root, 'src/services/node-executor-registry.ts'), 'utf8')
    expect(nodeExecutors).toContain("url.hostname === 'generativelanguage.googleapis.com'")
    expect(nodeExecutors).toContain('/models/[^/]+:generateContent$')
    expect(nodeExecutors).toContain('Array.isArray(body.contents)')
    expect(nodeExecutors).toContain("provider: 'gemini', format: 'gemini'")
    expect(nodeExecutors).toContain('generationConfig.maxOutputTokens')
    expect(nodeExecutors).toContain('geminiUsage.promptTokenCount')
    expect(nodeExecutors).toContain('geminiUsage.candidatesTokenCount')
    expect(nodeExecutors).toContain('geminiUsage.thoughtsTokenCount')
    expect(nodeExecutors).toContain('geminiUsage.cachedContentTokenCount')
    expect(nodeExecutors).toContain('geminiUsage.totalTokenCount')
    expect(nodeExecutors).toContain('geminiUsageValid')
    expect(nodeExecutors).toContain('cacheReadInputTokens: geminiCacheRead')
    expect(nodeExecutors.indexOf('reserveAiRunBudget(orgId, runId, spec.requestedTokens')).toBeLessThan(nodeExecutors.indexOf("const result = await customConnectorFetch(target, requestInit, spec.provider === 'local')"))
  })

  test('managed integration routes expose budget denials and retain request IDs from provider headers', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/integrations/[key]/execute/route.ts'), 'utf8')
    const manager = fs.readFileSync(path.join(root, 'src/services/integration-manager.ts'), 'utf8')
    const embedding = fs.readFileSync(path.join(root, 'src/services/connectors/openai-extra.ts'), 'utf8')
    expect(route).toContain("result.code === 'AI_DAILY_BUDGET_EXCEEDED'")
    expect(route).toContain("result.code === 'AI_BUDGET_UNAVAILABLE'")
    expect(manager).toContain('FLOWPILOT_LOCAL_AI_BASE_URL')
    expect(manager).toContain("provider: process.env.FLOWPILOT_LOCAL_AI_BASE_URL ? 'local' : 'openai', model, kind: 'embedding'")
    expect(manager).toContain("response.headers.get('x-request-id')")
    expect(manager).toContain('record.providerRequestIds')
    expect(embedding).toContain('FLOWPILOT_LOCAL_AI_BASE_URL')
    expect(embedding).toContain("response.headers.get('x-request-id')")
  })

  test('metered integrations retain reserved tokens when provider usage is absent', () => {
    const manager = fs.readFileSync(path.join(root, 'src/services/integration-manager.ts'), 'utf8')
    expect(manager).toContain("usage.details.usageReported === false ? reservedTokens : usage.actualTokens")
    expect(manager).toContain("await finalizeAiRunBudget(expectedScope.orgId, budgetRunId, chargedTokens, 'completed', usage.details)")
  })

  test('local provider instrumentation is loopback-only and remains under shared workflow budgets', () => {
    const orchestrator = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
    const nodeExecutors = fs.readFileSync(path.join(root, 'src/services/node-executor-registry.ts'), 'utf8')
    const urlSafety = fs.readFileSync(path.join(root, 'src/lib/url-safety.ts'), 'utf8')
    expect(orchestrator).toContain('FLOWPILOT_LOCAL_AI_BASE_URL')
    expect(orchestrator).toContain('assertLoopbackHttpUrl')
    expect(urlSafety).toContain("url.protocol !== 'http:'")
    expect(urlSafety).toContain("['127.0.0.1', 'localhost', '::1'].includes(hostname)")
    expect(nodeExecutors).toContain("provider === 'local' && Boolean(process.env.FLOWPILOT_LOCAL_AI_BASE_URL)")
    expect(nodeExecutors).toContain('allowPrivate: localTestProvider, allowHttp: localTestProvider')
    expect(fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')).toContain('reserveAiRunBudget(executionOrgId, aiReservationId')
  })

  test('provider request IDs reach the shared budget finalizer across AI paths', () => {
    const budget = fs.readFileSync(path.join(root, 'src/services/ai-budget.ts'), 'utf8')
    expect(budget).toContain('providerRequestIds: Array.isArray(usage.providerRequestIds)')
    expect(budget).toContain('provider_request_ids: requestIds')
    const orchestrator = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
    expect(orchestrator).toContain('collectProviderRequestIds')
    expect(orchestrator).toContain('embedding.providerRequestIds')
    const rag = fs.readFileSync(path.join(root, 'src/services/rag-service.ts'), 'utf8')
    expect(rag).toContain('providerRequestIds: [...new Set(requestIds)]')
    const ingestion = fs.readFileSync(path.join(root, 'src/services/knowledge-base-ingestion.ts'), 'utf8')
    expect(ingestion).toContain('providerRequestIds: [...new Set(providerRequestIds)]')
    for (const file of ['src/app/api/v1/ai/agent/run/route.ts','src/app/api/v1/ai/rag/query/route.ts','src/app/api/v1/ai/workflows/explain/route.ts','src/app/api/v1/ai/workflows/generate/route.ts','src/app/api/v1/ai/executions/debug/route.ts','src/app/api/v1/knowledge-base/route.ts']) {
      expect(fs.readFileSync(path.join(root, file), 'utf8')).toContain('providerRequestIds:')
    }
  })

  test('RAG usage includes actual embedding usage when provider reports it', () => {
    const ragService = fs.readFileSync(path.join(root, 'src/services/rag-service.ts'), 'utf8')
    const orchestrator = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
    expect(ragService).toContain('usageTokens')
    expect(orchestrator).toContain('embeddingTokens: embedding.usageTokens')
    expect(orchestrator).toContain('embeddingModel')
  })
})


describe('extended provider cache-write persistence', () => {
  test('extracts and persists 30-minute and 12-hour cache-write dimensions without dropping them before pricing', () => {
    const budget = fs.readFileSync(path.join(root, 'src/services/ai-budget.ts'), 'utf8')
    expect(budget).toContain('cacheWrite30mInputTokens')
    expect(budget).toContain('cacheWrite12hInputTokens')
    expect(budget).toContain("rpc('finalize_ai_run_cost_v3'")
    expect(budget).toContain('p_cache_write_30m_input_tokens: cacheWrite30mInputTokens')
    expect(budget).toContain('p_cache_write_12h_input_tokens: cacheWrite12hInputTokens')
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0059_ai_extended_cache_write_accounting.sql'), 'utf8')
    expect(migration).toContain('cache_write_30m_input_tokens bigint')
    expect(migration).toContain('cache_write_12h_input_tokens bigint')
    expect(migration).toContain('p_cache_write_30m_input_tokens')
    expect(migration).toContain('p_cache_write_12h_input_tokens')
  })
})
)
    expect(nodeExecutors).toContain("Array.isArray(body.contents)")
    expect(nodeExecutors).toContain("provider: 'gemini', format: 'gemini'")
    expect(nodeExecutors).toContain('generationConfig.maxOutputTokens')
    expect(nodeExecutors).toContain('geminiUsage.promptTokenCount')
    expect(nodeExecutors).toContain('geminiUsage.candidatesTokenCount')
    expect(nodeExecutors.indexOf('reserveAiRunBudget(orgId, runId, spec.requestedTokens')).toBeLessThan(nodeExecutors.indexOf('const result = await customConnectorFetch(target, requestInit, spec.provider === \'local\')'))
  })

  test('managed integration routes expose budget denials and retain request IDs from provider headers', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/integrations/[key]/execute/route.ts'), 'utf8')
    const manager = fs.readFileSync(path.join(root, 'src/services/integration-manager.ts'), 'utf8')
    const embedding = fs.readFileSync(path.join(root, 'src/services/connectors/openai-extra.ts'), 'utf8')
    expect(route).toContain("result.code === 'AI_DAILY_BUDGET_EXCEEDED'")
    expect(route).toContain("result.code === 'AI_BUDGET_UNAVAILABLE'")
    expect(manager).toContain('FLOWPILOT_LOCAL_AI_BASE_URL')
    expect(manager).toContain("provider: process.env.FLOWPILOT_LOCAL_AI_BASE_URL ? 'local' : 'openai', model, kind: 'embedding'")
    expect(manager).toContain('response.headers.get(\'x-request-id\')')
    expect(manager).toContain('record.providerRequestIds')
    expect(embedding).toContain('FLOWPILOT_LOCAL_AI_BASE_URL')
    expect(embedding).toContain('response.headers.get(\'x-request-id\')')
  })

  test('metered integrations retain reserved tokens when provider usage is absent', () => {
    const manager = fs.readFileSync(path.join(root, 'src/services/integration-manager.ts'), 'utf8')
    expect(manager).toContain("usage.details.usageReported === false ? reservedTokens : usage.actualTokens")
    expect(manager).toContain("await finalizeAiRunBudget(expectedScope.orgId, budgetRunId, chargedTokens, 'completed', usage.details)")
  })

  test('local provider instrumentation is loopback-only and remains under shared workflow budgets', () => {
    const orchestrator = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
    const nodeExecutors = fs.readFileSync(path.join(root, 'src/services/node-executor-registry.ts'), 'utf8')
    const urlSafety = fs.readFileSync(path.join(root, 'src/lib/url-safety.ts'), 'utf8')
    expect(orchestrator).toContain('FLOWPILOT_LOCAL_AI_BASE_URL')
    expect(orchestrator).toContain('assertLoopbackHttpUrl')
    expect(urlSafety).toContain("url.protocol !== 'http:'")
    expect(urlSafety).toContain("['127.0.0.1', 'localhost', '::1'].includes(hostname)")
    expect(nodeExecutors).toContain("provider === 'local' && Boolean(process.env.FLOWPILOT_LOCAL_AI_BASE_URL)")
    expect(nodeExecutors).toContain('allowPrivate: localTestProvider, allowHttp: localTestProvider')
    expect(fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')).toContain('reserveAiRunBudget(executionOrgId, aiReservationId')
  })

  test('provider request IDs reach the shared budget finalizer across AI paths', () => {
    const budget = fs.readFileSync(path.join(root, 'src/services/ai-budget.ts'), 'utf8')
    expect(budget).toContain('providerRequestIds: Array.isArray(usage.providerRequestIds)')
    expect(budget).toContain('provider_request_ids: requestIds')
    const orchestrator = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
    expect(orchestrator).toContain('collectProviderRequestIds')
    expect(orchestrator).toContain('embedding.providerRequestIds')
    const rag = fs.readFileSync(path.join(root, 'src/services/rag-service.ts'), 'utf8')
    expect(rag).toContain('providerRequestIds: [...new Set(requestIds)]')
    const ingestion = fs.readFileSync(path.join(root, 'src/services/knowledge-base-ingestion.ts'), 'utf8')
    expect(ingestion).toContain('providerRequestIds: [...new Set(providerRequestIds)]')
    for (const file of ['src/app/api/v1/ai/agent/run/route.ts','src/app/api/v1/ai/rag/query/route.ts','src/app/api/v1/ai/workflows/explain/route.ts','src/app/api/v1/ai/workflows/generate/route.ts','src/app/api/v1/ai/executions/debug/route.ts','src/app/api/v1/knowledge-base/route.ts']) {
      expect(fs.readFileSync(path.join(root, file), 'utf8')).toContain('providerRequestIds:')
    }
  })

  test('RAG usage includes actual embedding usage when provider reports it', () => {
    const ragService = fs.readFileSync(path.join(root, 'src/services/rag-service.ts'), 'utf8')
    const orchestrator = fs.readFileSync(path.join(root, 'src/services/ai-orchestrator.ts'), 'utf8')
    expect(ragService).toContain('usageTokens')
    expect(orchestrator).toContain('embeddingTokens: embedding.usageTokens')
    expect(orchestrator).toContain('embeddingModel')
  })
})


describe('extended provider cache-write persistence', () => {
  test('extracts and persists 30-minute and 12-hour cache-write dimensions without dropping them before pricing', () => {
    const budget = fs.readFileSync(path.join(root, 'src/services/ai-budget.ts'), 'utf8')
    expect(budget).toContain('cacheWrite30mInputTokens')
    expect(budget).toContain('cacheWrite12hInputTokens')
    expect(budget).toContain("rpc('finalize_ai_run_cost_v3'")
    expect(budget).toContain('p_cache_write_30m_input_tokens: cacheWrite30mInputTokens')
    expect(budget).toContain('p_cache_write_12h_input_tokens: cacheWrite12hInputTokens')
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0059_ai_extended_cache_write_accounting.sql'), 'utf8')
    expect(migration).toContain('cache_write_30m_input_tokens bigint')
    expect(migration).toContain('cache_write_12h_input_tokens bigint')
    expect(migration).toContain('p_cache_write_30m_input_tokens')
    expect(migration).toContain('p_cache_write_12h_input_tokens')
  })
})
