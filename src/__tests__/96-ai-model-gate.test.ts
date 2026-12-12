import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { gateAiModel } from '@/services/ai-model-gate'
import { encryptCredential } from '@/services/credential-vault'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import { isProviderApiPath, mockProviderDns } from './provider-test-dns'

mockProviderDns()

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
let EXPLAIN: (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
let providerCalls = 0
const prevKey = process.env.OPENAI_API_KEY

beforeAll(async () => {
  process.env.OPENAI_API_KEY = 'sk-test'
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isProviderApiPath(input, '/v1/chat/completions')) return original.fetch(input, init)
    providerCalls++
    return new Response(JSON.stringify({ id: 'c1', choices: [{ message: { content: 'It does things.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  EXPLAIN = (await import('@/app/api/v1/ai/workflows/explain/route')).POST as unknown as typeof EXPLAIN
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
  Object.assign(tables, { credentials: [], organizations: [{ id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }, { id: 'org-b', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }], profiles: [], organization_members: [], ai_model_policies: [], ai_budget_reservations: [], audit_logs: [], projects: [], workflows: [] })
  failTables = new Set()
  providerCalls = 0
})
const setPolicy = (overrides: Row = {}) =>
  tables.ai_model_policies.push({ org_id: 'org-a', allowed_models: null, fallback_enabled: true, fallback_models: ['openai:gpt-4o'], max_cost_per_request_microusd: null, ...overrides })
const gate = (model = 'gpt-4o-mini', provider = 'openai', tokens = 5000, orgId = 'org-a') =>
  gateAiModel({ orgId, provider, model, estimatedInputTokens: 0, maxOutputTokens: tokens })

describe('gateAiModel', () => {
  test('no policy: allowed, nothing is evaluated', async () => {
    expect(await gate('anything-goes')).toEqual({ ok: true })
  })
  test('an allowlist refuses other models and allows listed ones', async () => {
    setPolicy({ allowed_models: ['openai:gpt-4o'] })
    expect(await gate('gpt-4o-mini')).toMatchObject({ ok: false, status: 403, code: 'AI_MODEL_NOT_ALLOWED' })
    expect(await gate('gpt-4o')).toEqual({ ok: true })
  })
  test("another organization's policy does not apply", async () => {
    setPolicy({ allowed_models: ['openai:gpt-4o'] })
    expect(await gate('gpt-4o-mini', 'openai', 5000, 'org-b')).toEqual({ ok: true })
  })
  test('a cost ceiling refuses a request whose worst-case cost is above it', async () => {
    setPolicy({ max_cost_per_request_microusd: 1 })
    expect(await gate('gpt-4o-mini', 'openai', 200_000)).toMatchObject({ ok: false, status: 403, code: 'AI_MODEL_OVER_COST_CEILING' })
  })
  test('an unreadable policy fails closed with 503', async () => {
    failTables.add('ai_model_policies')
    expect(await gate()).toMatchObject({ ok: false, status: 503, code: 'AI_MODEL_POLICY_UNAVAILABLE' })
  })
  test('a fallback entry never makes a disallowed primary model pass', async () => {
    setPolicy({ allowed_models: ['openai:gpt-4o'], fallback_enabled: true, fallback_models: ['openai:gpt-4o-mini'] })
    expect(await gate('gpt-4o-mini')).toMatchObject({ ok: false, code: 'AI_MODEL_NOT_ALLOWED' })
  })
})

describe('workflow explain route is governed', () => {
  async function explain() {
    tables.profiles.push({ id: 'u1', org_id: 'org-a', email: 'u1@example.com' })
    tables.organization_members.push({ org_id: 'org-a', user_id: 'u1', status: 'active', role: 'member', email: 'u1@example.com' })
    tables.projects.push({ id: 'p1', org_id: 'org-a' })
    // The explain route only uses a credential attached to the project (platform keys are an explicit opt-in).
    tables.credentials.push({ id: 'cred-openai', project_id: 'p1', integration_id: 'openai', name: 'openai', is_valid: true, auth_type: 'api_key', encrypted_data: encryptCredential({ apiKey: 'sk-test-project' }), projects: { org_id: 'org-a' } })
    tables.workflows.push({ id: 'w1', project_id: 'p1', name: 'W', description: '', version: 1, is_valid: true, validation_errors: [], definition: { nodes: [{ id: 'n1', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} }], edges: [] } })
    const token = await auth.mint('u1')
    return EXPLAIN(new NextRequest('https://app.test/api/v1/ai/workflows/explain', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ projectId: 'p1', workflowId: 'w1' }) }), { params: Promise.resolve({}) })
  }
  test('with no policy the provider is called as before', async () => {
    const response = await explain()
    expect(response.status).toBe(200)
    expect(providerCalls).toBe(1)
  })
  test('a disallowed model is refused with a stable code before any budget is reserved or provider call is made', async () => {
    setPolicy({ allowed_models: ['anthropic:claude-sonnet-5-5'] })
    const response = await explain()
    expect(response.status).toBe(403)
    expect((await response.json()).code).toBe('AI_MODEL_NOT_ALLOWED')
    expect(providerCalls).toBe(0)
    expect(tables.ai_budget_reservations).toHaveLength(0)
  })
  test('an unreadable policy returns 503 and makes no provider call', async () => {
    failTables.add('ai_model_policies')
    const response = await explain()
    expect(response.status).toBe(503)
    expect(providerCalls).toBe(0)
    expect(tables.ai_budget_reservations).toHaveLength(0)
  })
})

describe('every single-model AI path consults the gate before reserving budget', () => {
  const sites: Array<[string, string]> = [
    ['src/services/execution-engine.ts', 'await reserveAiRunBudget('],
    ['src/app/api/v1/ai/rag/query/route.ts', 'await reserveAiRunBudget('],
    ['src/app/api/v1/ai/workflows/generate/route.ts', 'await reserveAiRunBudget('],
    ['src/app/api/v1/ai/workflows/explain/route.ts', 'await reserveAiRunBudget('],
    ['src/services/execution-diagnosis.ts', 'await reserveAiRunBudget('],
    ['src/services/integration-manager.ts', 'await reserveAiRunBudget('],
    ['src/services/node-executors/integrations.ts', 'await reserveAiRunBudget('],
  ]
  for (const [file, marker] of sites) {
    test(file, () => {
      const source = readFileSync(file, 'utf8')
      const gateAt = source.indexOf('await gateAiModel(')
      const reserveAt = source.indexOf(marker)
      expect(gateAt).toBeGreaterThan(-1)
      expect(gateAt).toBeLessThan(reserveAt)
      expect(source).toMatch(/!(modelGate|gate)\.ok/)
    })
  }
})
