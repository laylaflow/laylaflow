import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { encryptCredential } from '@/services/credential-vault'
import { executeIntegrationOperation } from '@/services/integration-manager'
import { createFakeDb, type Row, type Tables } from './session-route-fixture'

// Integration-manager AI operations (openai chat_completion) under an org model policy.

const tables: Tables = {}
let providerCalls = 0
let failUsageFinalization = false
const fake = createFakeDb(tables, {
  rpc: (name, args) => {
    if (name === 'reserve_ai_run_budget_with_attribution') {
      tables.ai_budget_reservations.push({ org_id: args.p_org_id, run_id: args.p_run_id, reserved_tokens: args.p_requested_tokens, status: 'reserved', operation: args.p_operation, provider: args.p_provider, model: args.p_model, created_at: new Date().toISOString() })
      return { data: [{ allowed: true, daily_limit: 1_000_000, used_tokens: 1, remaining_tokens: 999_999 }], error: null }
    }
    if (name === 'get_ai_month_usage') return { data: 0, error: null }
    if (name === 'get_ai_pricing_profile') return { data: [], error: null }
    if (name === 'record_ai_run_pending_settlement') return { data: true, error: null }
    if (name === 'finalize_ai_run_cost_v3') return failUsageFinalization ? { data: null, error: { message: 'simulated ledger outage' } } : { data: true, error: null }
    return undefined
  },
})
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc, fetch: globalThis.fetch }

beforeAll(() => {
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).startsWith('https://api.openai.com')) return original.fetch(input, init)
    providerCalls++
    return new Response(JSON.stringify({ id: 'c1', choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
})
afterAll(() => {
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
  globalThis.fetch = original.fetch
})
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { organizations: [{ id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }], credentials: [], ai_model_policies: [], ai_budget_reservations: [] })
  tables.credentials.push({ id: 'cred-1', integration_id: 'openai', auth_type: 'api_key', project_id: 'p1', is_valid: true, projects: { org_id: 'org-a' }, encrypted_data: encryptCredential({ apiKey: 'sk-test' }) })
  providerCalls = 0
  failUsageFinalization = false
})
const setPolicy = (overrides: Row = {}) =>
  tables.ai_model_policies.push({ org_id: 'org-a', allowed_models: null, fallback_enabled: false, fallback_models: [], max_cost_per_request_microusd: null, ...overrides })
const chat = (model: string) => executeIntegrationOperation('cred-1', 'chat_completion', { model, messages: [{ role: 'user', content: 'hello' }] } as Row, undefined, { projectId: 'p1', integrationId: 'openai', orgId: 'org-a' })

describe('integration AI operations and the org model policy', () => {
  test('no policy: the call proceeds and reserves budget', async () => {
    const result = await chat('gpt-4o-mini')
    expect(result.code).toBeUndefined()
    expect(providerCalls).toBe(1)
    expect(tables.ai_budget_reservations).toHaveLength(1)
  })

  test('preserves successful provider output and pending reservation when usage settlement fails', async () => {
    failUsageFinalization = true
    const result = await chat('gpt-4o-mini')
    expect(result.code).toBe('AI_USAGE_FINALIZATION_FAILED')
    expect(result.retryable).toBe(false)
    expect(result.data).toBeTruthy()
    expect(providerCalls).toBe(1)
    expect(tables.ai_budget_reservations).toHaveLength(1)
    expect(tables.ai_budget_reservations[0].status).toBe('reserved')
  })

  test('a disallowed model is refused before budget is reserved or the provider is called', async () => {
    setPolicy({ allowed_models: ['openai:gpt-4o'] })
    const result = await chat('gpt-4o-mini')
    expect(result.code).toBe('AI_MODEL_NOT_ALLOWED')
    expect(providerCalls).toBe(0)
    expect(tables.ai_budget_reservations).toHaveLength(0)
  })
  test('an allowed model still runs', async () => {
    setPolicy({ allowed_models: ['openai:gpt-4o-mini'] })
    const result = await chat('gpt-4o-mini')
    expect(result.code).toBeUndefined()
    expect(providerCalls).toBe(1)
  })
})
