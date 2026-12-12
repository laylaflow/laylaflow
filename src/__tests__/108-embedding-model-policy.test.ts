import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { supabaseAdmin } from '@/lib/db'
import { gateAiModel, gateEmbeddingModel } from '@/services/ai-model-gate'
import { AiModelPolicyInputSchema, normalizeAiModelPolicy } from '@/services/ai-model-policy'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'

// The gate is shared by workflow AI nodes, RAG, workflow generate/explain and
// execution debug. The in-memory database stands in for Supabase; the real
// policy loader, router and explain route run.

const tables: Tables = {}
let failTables = new Set<string>()
const fake = createFakeDb(tables, {
  failure: (table) => (failTables.has(table) ? { message: 'database unavailable' } : null),
  rpc: (name, args) => {
    if (name === 'reserve_ai_run_budget_with_attribution') {
      tables.ai_budget_reservations.push({ org_id: args.p_org_id, run_id: args.p_run_id, reserved_tokens: args.p_requested_tokens, status: 'reserved', operation: args.p_operation, provider: args.p_provider, model: args.p_model, created_at: new Date().toISOString() })
      return { data: [{ allowed: true, daily_limit: 1_000_000, used_tokens: 1, remaining_tokens: 999_999 }], error: null }
    }
    if (name === 'get_ai_month_usage') return { data: 0, error: null }
    if (name === 'get_ai_pricing_profile') return { data: [], error: null }
    // The run records its settlement evidence before it finalizes (migration 0076).
    if (name === 'record_ai_run_pending_settlement') return { data: true, error: null }
    if (name === 'finalize_ai_run_cost_v3') return { data: true, error: null }
    return undefined
  },
})
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc, fetch: globalThis.fetch }
let auth: Awaited<ReturnType<typeof startSessionAuth>>
let _providerCalls = 0
const prevKey = process.env.OPENAI_API_KEY

beforeAll(async () => {
  process.env.OPENAI_API_KEY = 'sk-test'
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).startsWith('https://api.openai.com')) return original.fetch(input, init)
    _providerCalls++
    return new Response(JSON.stringify({ id: 'c1', choices: [{ message: { content: 'It does things.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
})
afterAll(() => {
  auth.stop()
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
  globalThis.fetch = original.fetch
  if (prevKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevKey
})
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { organizations: [{ id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }, { id: 'org-b', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }], profiles: [], organization_members: [], ai_model_policies: [], ai_budget_reservations: [], audit_logs: [], projects: [], workflows: [] })
  failTables = new Set()
  _providerCalls = 0
})
const setPolicy = (overrides: Row = {}) =>
  tables.ai_model_policies.push({ org_id: 'org-a', allowed_models: null, fallback_enabled: false, fallback_models: [], max_cost_per_request_microusd: null, allowed_embedding_models: null, ...overrides })
const gate = (model = 'text-embedding-3-small', provider = 'openai', tokens = 1000, orgId = 'org-a') =>
  gateEmbeddingModel({ orgId, provider, model, estimatedTokens: tokens })

describe('gateEmbeddingModel', () => {
  test('no policy still enforces the knowledge-base vector dimension contract', async () => {
    const kb = (model: string) => gateEmbeddingModel({ orgId: 'org-a', provider: 'openai', model, estimatedTokens: 1000, task: 'knowledge_base' })
    expect(await gate('text-embedding-3-small')).toEqual({ ok: true })
    expect(await kb('text-embedding-3-small')).toEqual({ ok: true })
    // Generic embedding work may use any verified model; only the knowledge base is tied to 1,536 dimensions.
    expect(await gate('text-embedding-3-large')).toEqual({ ok: true })
    expect(await kb('text-embedding-3-large')).toMatchObject({ ok: false, status: 403, code: 'AI_EMBEDDING_DIMENSION_UNSUPPORTED' })
    setPolicy({ allowed_models: ['openai:gpt-4o'] })
    expect(await gate('text-embedding-3-small')).toEqual({ ok: true })
  })
  test('an embedding allowlist refuses other models and the local provider', async () => {
    setPolicy({ allowed_embedding_models: ['openai:text-embedding-3-small'] })
    expect(await gate('text-embedding-ada-002')).toMatchObject({ ok: false, status: 403, code: 'AI_MODEL_NOT_ALLOWED' })
    expect(await gate('text-embedding-3-small', 'local')).toMatchObject({ ok: false, code: 'AI_MODEL_NOT_ALLOWED' })
    expect(await gate('text-embedding-3-small')).toEqual({ ok: true })
  })
  test('an empty embedding list refuses everything', async () => {
    setPolicy({ allowed_embedding_models: [] })
    expect(await gate()).toMatchObject({ ok: false, code: 'AI_MODEL_NOT_ALLOWED' })
  })
  test("another organization's policy does not apply", async () => {
    setPolicy({ allowed_embedding_models: [] })
    expect(await gate('text-embedding-3-small', 'openai', 1000, 'org-b')).toEqual({ ok: true })
  })
  test('the cost ceiling applies: over-ceiling and unpriced are refused', async () => {
    setPolicy({ max_cost_per_request_microusd: 5 })
    expect(await gate('text-embedding-3-small', 'openai', 100)).toEqual({ ok: true })
    expect(await gate('text-embedding-3-small', 'openai', 1000)).toMatchObject({ ok: false, code: 'AI_MODEL_OVER_COST_CEILING' })
    expect(await gate('text-embedding-9-unknown')).toMatchObject({ ok: false, code: 'AI_EMBEDDING_MODEL_UNVERIFIED' })
    expect(await gate('text-embedding-3-small', 'local')).toMatchObject({ ok: false, code: 'AI_MODEL_UNPRICED' })
  })
  test('an unreadable policy fails closed with 503', async () => {
    failTables.add('ai_model_policies')
    expect(await gate()).toMatchObject({ ok: false, status: 503, code: 'AI_MODEL_POLICY_UNAVAILABLE' })
  })
  test('chat task profiles are enforced even without an organization model policy', async () => {
    expect(await gateAiModel({ orgId: 'org-a', provider: 'openai', model: 'gpt-6-astra', estimatedInputTokens: 1000, maxOutputTokens: 1000, task: 'agent' })).toMatchObject({ ok: false, status: 403, code: 'AI_MODEL_TOOLS_UNSUPPORTED' })
    expect(await gateAiModel({ orgId: 'org-a', provider: 'openai', model: 'gpt-4o-mini', estimatedInputTokens: 1000, maxOutputTokens: 1000, task: 'agent' })).toEqual({ ok: true })
    expect(await gateAiModel({ orgId: 'org-a', provider: 'openai', model: 'gpt-4o-mini', estimatedInputTokens: 16_001, maxOutputTokens: 100, task: 'docs_chat' })).toMatchObject({ ok: false, status: 403, code: 'AI_TASK_INPUT_LIMIT' })
  })
  test('the chat gate is unaffected by the embedding list', async () => {
    setPolicy({ allowed_embedding_models: [] })
    expect(await gateAiModel({ orgId: 'org-a', provider: 'openai', model: 'gpt-4o', estimatedInputTokens: 0, maxOutputTokens: 100 })).toEqual({ ok: true })
  })
})

describe('policy validation for embeddings', () => {
  const parse = (over: Record<string, unknown>) => normalizeAiModelPolicy(AiModelPolicyInputSchema.parse({ allowedModels: null, fallbackEnabled: false, ...over }))
  test('normalizes, de-duplicates and keeps null as any', () => {
    expect(parse({})).toMatchObject({ policy: { allowedEmbeddingModels: null } })
    expect(parse({ allowedEmbeddingModels: ['OpenAI:text-embedding-3-small', 'openai:text-embedding-3-small'] })).toMatchObject({ policy: { allowedEmbeddingModels: ['openai:text-embedding-3-small'] } })
  })
  test('accepts a 3,072-dimensional model, which generic embedding work may use (the knowledge base still refuses it)', () => {
    expect(parse({ allowedEmbeddingModels: ['openai:text-embedding-3-large'] })).toMatchObject({ policy: { allowedEmbeddingModels: ['openai:text-embedding-3-large'] } })
  })
  test.each([['a chat model', 'openai:gpt-4o'], ['another provider', 'anthropic:text-embedding-3-small'], ['an unverified embedding model', 'openai:text-embedding-9-unknown'], ['the local provider', 'local:text-embedding-3-small']])('rejects %s', (_label, entry) => {
    expect(parse({ allowedEmbeddingModels: [entry] })).toHaveProperty('error')
  })
})

describe('every embedding path consults the embedding gate before reserving budget', () => {
  const sites: Array<[string, string]> = [
    ['src/app/api/v1/ai/rag/query/route.ts', 'await reserveAiRunBudget('],
    ['src/services/knowledge-ingest-with-budget.ts', 'await reserveAiRunBudget('],
    ['src/services/integration-manager.ts', 'await reserveAiRunBudget('],
    ['src/services/node-executors/integrations.ts', 'await reserveAiRunBudget('],
  ]
  for (const [file, marker] of sites) {
    test(file, () => {
      const source = readFileSync(file, 'utf8')
      const gateAt = source.indexOf('await gateEmbeddingModel(')
      expect(gateAt).toBeGreaterThan(-1)
      expect(gateAt).toBeLessThan(source.indexOf(marker, 0) === -1 ? Infinity : source.indexOf(marker))
      expect(source).toMatch(/!(embeddingGate|gate)\.ok/)
    })
  }
  test('the workflow RAG node and the custom connector both gate embeddings, and the integration gate covers the embedding kind', () => {
    const executorDir = 'src/services/node-executors'
    const executorSource = ['src/services/node-executor-registry.ts', ...readdirSync(executorDir).filter(f => f.endsWith('.ts')).map(f => `${executorDir}/${f}`)].map(f => readFileSync(f, 'utf8')).join('\n')
    expect(executorSource.match(/await gateEmbeddingModel\(/g)?.length).toBe(2)
    const ai = readFileSync('src/services/node-executors/ai.ts', 'utf8')
    const rag = ai.slice(ai.indexOf('const ragQueryExecutor'), ai.indexOf('const aiAgentExecutor'))
    expect(rag.indexOf('gateEmbeddingModel(')).toBeLessThan(rag.indexOf('runRAGPipeline('))
    expect(readFileSync('src/services/integration-manager.ts', 'utf8')).toContain(": await gateEmbeddingModel(")
  })
})
