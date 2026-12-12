import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { runReActLoop } from '@/services/ai-orchestrator'
import { LlmProviderError, isFallbackEligibleError } from '@/services/llm-provider-error'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import { isProviderApiPath, mockProviderDns } from './provider-test-dns'

mockProviderDns()

// Drives the REAL agent-run and model-policy route handlers: real JWT
// verification, real policy loading, real routing, real budget and audit calls.
// Only the database (in memory) and the outbound provider fetch are replaced.

const SONNET = 'gpt-4o'
const HAIKU = 'gpt-4o-mini'

const tables: Tables = {}
const budget = { denied: new Set<string>() }
let providerCalls: Array<{ provider: string; model: string; key: string }> = []
let providerBehaviour: Record<string, { status: number; body?: unknown }> = {}
let failTables: Set<string> = new Set()

const fake = createFakeDb(tables, {
  failure: (table) => (failTables.has(table) ? { message: 'database unavailable' } : null),
  rpc: (name, args) => {
    if (name === 'reserve_ai_run_budget_with_attribution') {
      const allowed = !budget.denied.has(String(args.p_run_id))
      if (allowed) tables.ai_budget_reservations.push({ org_id: args.p_org_id, run_id: args.p_run_id, reserved_tokens: args.p_requested_tokens, status: 'reserved', operation: args.p_operation, provider: args.p_provider, model: args.p_model })
      return { data: [{ allowed, daily_limit: 1_000_000, used_tokens: allowed ? 10 : 1_000_000, remaining_tokens: allowed ? 999_990 : 0 }], error: null }
    }
    if (name === 'get_ai_month_usage') return { data: 0, error: null }
    if (name === 'get_ai_pricing_profile') return { data: [], error: null }
    // The run records its settlement evidence before it finalizes (migration 0076).
    if (name === 'record_ai_run_pending_settlement') return { data: true, error: null }
    if (name === 'finalize_ai_run_cost_v3') {
      const row = tables.ai_budget_reservations.find(r => r.run_id === args.p_run_id && r.org_id === args.p_org_id)
      if (!row) return { data: false, error: null }
      Object.assign(row, { status: args.p_status, actual_tokens: args.p_actual_tokens, cost_status: args.p_cost_status })
      return { data: true, error: null }
    }
    return undefined
  },
})

let auth: Awaited<ReturnType<typeof startSessionAuth>>
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc, fetch: globalThis.fetch }
let AGENT_POST: (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
let POLICY: { GET: typeof AGENT_POST; PUT: typeof AGENT_POST; DELETE: typeof AGENT_POST }

const okProvider = (provider: string, model: string) => provider === 'anthropic'
  ? { id: `msg_${model}`, content: [{ type: 'text', text: `answer from ${model}` }], stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 50 } }
  : { id: `chatcmpl_${model}`, choices: [{ message: { content: `answer from ${model}` }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } }

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const provider = isProviderApiPath(url, '/v1/messages') ? 'anthropic' : isProviderApiPath(url, '/v1/chat/completions') ? 'openai' : null
    if (!provider) return original.fetch(input, init)
    const model = JSON.parse(String(init?.body)).model as string
    providerCalls.push({ provider, model, key: `${provider}:${model}` })
    const behaviour = providerBehaviour[`${provider}:${model}`]
    if (behaviour && behaviour.status !== 200) {
      return new Response(JSON.stringify(behaviour.body ?? { error: { message: 'provider says no' } }), { status: behaviour.status, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify(okProvider(provider, model)), { status: 200, headers: { 'content-type': 'application/json', 'request-id': `req_${model}` } })
  }) as typeof fetch
  AGENT_POST = (await import('@/app/api/v1/ai/agent/run/route')).POST as unknown as typeof AGENT_POST
  POLICY = (await import('@/app/api/v1/ai/model-policy/route')) as unknown as typeof POLICY
})

afterAll(() => {
  auth.stop()
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
  globalThis.fetch = original.fetch
})

let userCounter = 0
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { organizations: [{ id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }, { id: 'org-b', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }], profiles: [], organization_members: [], ai_model_policies: [], agent_runs: [], ai_budget_reservations: [], audit_logs: [], api_tokens: [] })
  budget.denied = new Set()
  providerCalls = []
  providerBehaviour = {}
  failTables = new Set()
  fake.rpcCalls.length = 0
})

async function signIn(role: 'owner' | 'admin' | 'member', orgId = 'org-a') {
  const userId = `user-${++userCounter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: orgId, user_id: userId, status: 'active', role, email: `${userId}@example.com` })
  return { userId, token: await auth.mint(userId) }
}
const setPolicy = (orgId: string, overrides: Row = {}) =>
  tables.ai_model_policies.push({ org_id: orgId, allowed_models: null, fallback_enabled: false, fallback_models: [], max_cost_per_request_microusd: null, ...overrides })

const call = (handler: typeof AGENT_POST, url: string, method: string, token: string | null, body?: unknown) =>
  handler(new NextRequest(url, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), { params: Promise.resolve({}) })
const runAgent = (token: string, extra: Row = {}) =>
  call(AGENT_POST, 'https://app.test/api/v1/ai/agent/run', 'POST', token, { provider: 'openai', model: SONNET, apiKey: 'sk-test', userMessage: 'hello', maxTokens: 500, maxIterations: 2, ...extra })
const reservation = (runId: string) => tables.ai_budget_reservations.find(r => r.run_id === runId)

describe('agent run without an organization policy (legacy behaviour is unchanged)', () => {
  test('a transient provider failure is a plain failure: no fallback, one attempt, nothing recorded as routing', async () => {
    providerBehaviour[`openai:${SONNET}`] = { status: 503 }
    const { token } = await signIn('member')
    const response = await runAgent(token)
    expect(response.status).toBe(500)
    expect(providerCalls.map(c => c.key)).toEqual([`openai:${SONNET}`])
    const run = tables.agent_runs[0]
    expect(run.status).toBe('failed')
    expect(run.error_code).toBe('PROVIDER_UNAVAILABLE')
    expect('routing' in run).toBe(false)
    expect(tables.ai_budget_reservations).toHaveLength(1)
    expect(tables.ai_budget_reservations[0].status).toBe('failed')
  })

  test('a successful run settles the single reservation with real usage and the provider request id', async () => {
    const { token } = await signIn('member')
    const response = await runAgent(token)
    expect(response.status).toBe(200)
    const data = (await response.json()).data
    expect(data.finalAnswer).toBe(`answer from ${SONNET}`)
    expect('routing' in data).toBe(false)
    expect(tables.ai_budget_reservations).toHaveLength(1)
    expect(tables.ai_budget_reservations[0]).toMatchObject({ status: 'completed', cost_status: 'priced' })
    expect(tables.ai_budget_reservations[0].provider_request_ids).toEqual([`chatcmpl_${SONNET}`, `req_${SONNET}`])
  })
})

describe('agent run with an organization policy', () => {
  test('a transient failure falls back to the listed model; each attempt has its own reservation and only the used one is charged', async () => {
    setPolicy('org-a', { fallback_enabled: true, fallback_models: [`openai:${HAIKU}`] })
    providerBehaviour[`openai:${SONNET}`] = { status: 503 }
    const { token } = await signIn('member')
    const response = await runAgent(token)
    expect(response.status).toBe(200)
    const data = (await response.json()).data
    expect(data.finalAnswer).toBe(`answer from ${HAIKU}`)
    expect(data.routing.used).toEqual({ provider: 'openai', model: HAIKU, role: 'fallback' })
    expect(data.routing.attempts.map((a: Row) => a.outcome)).toEqual(['failed', 'succeeded'])
    expect(providerCalls.map(c => c.key)).toEqual([`openai:${SONNET}`, `openai:${HAIKU}`])

    const runId = tables.agent_runs[0].id
    expect(reservation(runId)).toMatchObject({ status: 'failed', actual_tokens: 0 })
    expect(reservation(`${runId}:fb1`)).toMatchObject({ status: 'completed', cost_status: 'priced' })
    // Provider request ids belong only to the attempt that served the request.
    expect(reservation(runId)!.provider_request_ids).toBeUndefined()
    expect(reservation(`${runId}:fb1`)!.provider_request_ids).toEqual([`chatcmpl_${HAIKU}`, `req_${HAIKU}`])
    // Attribution records the model each attempt actually used.
    expect(reservation(runId)!.model).toBe(SONNET)
    expect(reservation(`${runId}:fb1`)!.model).toBe(HAIKU)

    expect(tables.agent_runs[0]).toMatchObject({ status: 'completed', model: HAIKU, error_code: null })
    expect(tables.agent_runs[0].routing).toEqual([
      { provider: 'openai', model: SONNET, role: 'primary', outcome: 'failed', code: 'PROVIDER_UNAVAILABLE' },
      { provider: 'openai', model: HAIKU, role: 'fallback', outcome: 'succeeded' },
    ])
  })

  test('an authentication failure is not papered over by a fallback', async () => {
    setPolicy('org-a', { fallback_enabled: true, fallback_models: [`openai:${HAIKU}`] })
    providerBehaviour[`openai:${SONNET}`] = { status: 401 }
    const { token } = await signIn('member')
    expect((await runAgent(token)).status).toBe(500)
    expect(providerCalls).toHaveLength(1)
    expect(tables.agent_runs[0].error_code).toBe('PROVIDER_HTTP_401')
    expect(tables.ai_budget_reservations).toHaveLength(1)
    expect(tables.ai_budget_reservations[0].status).toBe('failed')
  })

  test('when every permitted model is unavailable the run fails after the bounded attempts and nothing stays reserved', async () => {
    setPolicy('org-a', { fallback_enabled: true, fallback_models: [`openai:${HAIKU}`, 'openai:gpt-4.1-mini'] })
    for (const model of [SONNET, HAIKU, 'gpt-4.1-mini']) providerBehaviour[`openai:${model}`] = { status: 529 }
    const { token } = await signIn('member')
    expect((await runAgent(token)).status).toBe(500)
    expect(providerCalls).toHaveLength(3)
    expect(tables.ai_budget_reservations).toHaveLength(3)
    expect(tables.ai_budget_reservations.every(r => r.status === 'failed')).toBe(true)
    expect(tables.agent_runs[0].status).toBe('failed')
    expect(tables.agent_runs[0].routing).toHaveLength(3)
  })

  test('a requested model outside the allowlist is refused before anything is reserved, called or recorded', async () => {
    setPolicy('org-a', { allowed_models: ['openai:gpt-4o-mini'] })
    const { token } = await signIn('member')
    const response = await runAgent(token)
    expect(response.status).toBe(403)
    expect((await response.json()).code).toBe('AI_MODEL_NOT_ALLOWED')
    expect(providerCalls).toHaveLength(0)
    expect(tables.ai_budget_reservations).toHaveLength(0)
    expect(tables.agent_runs).toHaveLength(0)
  })

  test('the per-request cost ceiling is enforced before the provider is called', async () => {
    setPolicy('org-a', { max_cost_per_request_microusd: 10 })
    const { token } = await signIn('member')
    const response = await runAgent(token)
    expect(response.status).toBe(403)
    expect((await response.json()).code).toBe('AI_MODEL_OVER_COST_CEILING')
    expect(providerCalls).toHaveLength(0)
    expect(tables.ai_budget_reservations).toHaveLength(0)
  })

  test('if the policy cannot be read the run is refused (fail closed), not run unrestricted', async () => {
    setPolicy('org-a', { allowed_models: ['openai:gpt-4o-mini'] })
    const { token } = await signIn('member')
    failTables.add('ai_model_policies')
    const response = await runAgent(token)
    expect(response.status).toBe(503)
    expect(providerCalls).toHaveLength(0)
    expect(tables.ai_budget_reservations).toHaveLength(0)
    expect(tables.agent_runs).toHaveLength(0)
  })

  test('when the daily budget refuses the fallback attempt, the fallback is never called and the first attempt is settled', async () => {
    setPolicy('org-a', { fallback_enabled: true, fallback_models: [`openai:${HAIKU}`] })
    providerBehaviour[`openai:${SONNET}`] = { status: 503 }
    const { token } = await signIn('member')
    // The run id is random, so refuse any fallback reservation.
    const originalRpc = fake.rpc
    ;(supabaseAdmin as any).rpc = (name: string, args: Row) => {
      if (name === 'reserve_ai_run_budget_with_attribution' && String(args.p_run_id).includes(':fb')) budget.denied.add(String(args.p_run_id))
      return originalRpc(name, args)
    }
    try {
      const response = await runAgent(token)
      expect(response.status).toBe(403)
      expect((await response.json()).error).toContain('Daily AI token budget reached')
    } finally {
      ;(supabaseAdmin as any).rpc = fake.rpc
    }
    expect(providerCalls.map(c => c.key)).toEqual([`openai:${SONNET}`])
    expect(tables.ai_budget_reservations).toHaveLength(1)
    expect(tables.ai_budget_reservations[0].status).toBe('failed')
    expect(tables.agent_runs[0].error_code).toBe('AI_DAILY_BUDGET_EXCEEDED')
  })

  test("one organization's policy never applies to another organization", async () => {
    setPolicy('org-b', { allowed_models: ['openai:gpt-4o-mini'] })
    const { token } = await signIn('member', 'org-a')
    expect((await runAgent(token)).status).toBe(200)
    const other = await signIn('member', 'org-b')
    const refused = await runAgent(other.token)
    expect(refused.status).toBe(403)
    expect((await refused.json()).code).toBe('AI_MODEL_NOT_ALLOWED')
  })

  test('routing only uses OpenAI or Anthropic: a stored Gemini fallback is dropped, and an Anthropic fallback is dropped because the caller key is OpenAI\'s, so it is never sent there', async () => {
    setPolicy('org-a', { fallback_enabled: true, fallback_models: ['anthropic:claude-haiku-5-5', 'gemini:gemini-3.5-flash-lite'] })
    providerBehaviour[`openai:${SONNET}`] = { status: 503 }
    const { token } = await signIn('member')
    expect((await runAgent(token)).status).toBe(500)
    expect(providerCalls.map(c => c.key)).toEqual([`openai:${SONNET}`])
  })

  test('an Anthropic run under a policy routes normally, and an OpenAI fallback is dropped because the caller key is Anthropic\'s', async () => {
    setPolicy('org-a', { fallback_enabled: true, fallback_models: ['openai:gpt-4o-mini'] })
    providerBehaviour['anthropic:claude-sonnet-5-5'] = { status: 503 }
    const { token } = await signIn('member')
    expect((await runAgent(token, { provider: 'anthropic', model: 'claude-sonnet-5-5' })).status).toBe(500)
    expect(providerCalls.map(c => c.key)).toEqual(['anthropic:claude-sonnet-5-5'])
    providerBehaviour = {}
    const ok = await runAgent(token, { provider: 'anthropic', model: 'claude-sonnet-5-5' })
    expect(ok.status).toBe(200)
    expect((await ok.json()).data.routing.used).toEqual({ provider: 'anthropic', model: 'claude-sonnet-5-5', role: 'primary' })
  })
})

describe('a tool already ran: the model call that follows must not be re-run elsewhere', () => {
  test('the ReAct loop marks a later provider failure as ineligible for fallback', async () => {
    let calls = 0
    const previous = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!isProviderApiPath(input, '/v1/messages')) return previous(input, init)
      calls += 1
      return calls === 1
        ? new Response(JSON.stringify({ id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'lookup', input: {} }], usage: { input_tokens: 5, output_tokens: 5 } }), { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response(JSON.stringify({ error: { message: 'overloaded' } }), { status: 503, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    let executed = 0
    try {
      const error = await runReActLoop({
        config: { provider: 'anthropic', model: SONNET, apiKey: 'k' },
        systemPrompt: 's', userMessage: 'u', maxIterations: 3,
        tools: [{ name: 'lookup', description: 'd', parameters: { type: 'object', properties: {} }, execute: async () => { executed += 1; return { ok: true } } }],
      }).catch(e => e)
      expect(executed).toBe(1)
      expect(error).toBeInstanceOf(LlmProviderError)
      expect(error.status).toBe(503)
      expect(error.afterToolExecution).toBe(true)
      expect(isFallbackEligibleError(error)).toBe(false)
    } finally {
      globalThis.fetch = previous
    }
  })
})

describe('/api/v1/ai/model-policy', () => {
  const URL = 'https://app.test/api/v1/ai/model-policy'
  const valid = { allowedModels: [`openai:${SONNET}`, `openai:${HAIKU}`], fallbackEnabled: true, fallbackModels: [`openai:${HAIKU}`], maxCostPerRequestMicrousd: 100_000 }

  test('any member can read the policy and the priced catalog; reading changes nothing', async () => {
    setPolicy('org-a', { allowed_models: [`openai:${SONNET}`] })
    const { token } = await signIn('member')
    const response = await call(POLICY.GET, URL, 'GET', token)
    expect(response.status).toBe(200)
    const data = (await response.json()).data
    expect(data.policy.allowedModels).toEqual([`openai:${SONNET}`])
    expect(data.catalog.models.some((m: Row) => m.model === SONNET)).toBe(true)
    expect(JSON.stringify(data)).not.toContain('org-a')
  })

  test('an organization with no policy reads as null', async () => {
    const { token } = await signIn('member')
    expect((await (await call(POLICY.GET, URL, 'GET', token)).json()).data.policy).toBeNull()
  })

  test('members cannot change or remove the policy', async () => {
    setPolicy('org-a', { allowed_models: [`openai:${SONNET}`] })
    const { token } = await signIn('member')
    expect((await call(POLICY.PUT, URL, 'PUT', token, valid)).status).toBe(403)
    expect((await call(POLICY.DELETE, URL, 'DELETE', token)).status).toBe(403)
    expect(tables.ai_model_policies[0].allowed_models).toEqual([`openai:${SONNET}`])
  })

  test('an admin saves a normalized policy scoped to their own organization and it takes effect on the next run', async () => {
    const admin = await signIn('admin')
    const response = await call(POLICY.PUT, URL, 'PUT', admin.token, valid)
    expect(response.status).toBe(200)
    expect(tables.ai_model_policies).toHaveLength(1)
    expect(tables.ai_model_policies[0]).toMatchObject({
      org_id: 'org-a', allowed_models: valid.allowedModels, fallback_enabled: true, fallback_models: valid.fallbackModels,
      max_cost_per_request_microusd: 100_000, updated_by: admin.userId,
    })
    providerBehaviour[`openai:${SONNET}`] = { status: 503 }
    const run = await runAgent(admin.token)
    expect(run.status).toBe(200)
    expect((await run.json()).data.routing.used.model).toBe(HAIKU)
  })

  test("an admin of one organization cannot read or overwrite another organization's policy", async () => {
    setPolicy('org-b', { allowed_models: ['openai:gpt-4o-mini'] })
    const adminA = await signIn('admin', 'org-a')
    const body = { ...valid, orgId: 'org-b' }
    expect((await call(POLICY.PUT, URL, 'PUT', adminA.token, body)).status).toBe(400) // unknown field rejected
    expect((await call(POLICY.PUT, URL, 'PUT', adminA.token, valid)).status).toBe(200)
    expect(tables.ai_model_policies.find(p => p.org_id === 'org-b')!.allowed_models).toEqual(['openai:gpt-4o-mini'])
    expect(await (await call(POLICY.GET, URL, 'GET', adminA.token)).json()).toMatchObject({ data: { policy: { allowedModels: valid.allowedModels } } })
    await call(POLICY.DELETE, URL, 'DELETE', adminA.token)
    expect(tables.ai_model_policies.map(p => p.org_id)).toEqual(['org-b'])
  })

  test.each([
    ['fallback outside the allowlist', { allowedModels: [`openai:${SONNET}`], fallbackEnabled: true, fallbackModels: [`openai:${HAIKU}`] }],
    ['unpriced fallback', { allowedModels: null, fallbackEnabled: true, fallbackModels: ['openai:custom-deployment'] }],
    ['fallback models while fallback is off', { allowedModels: null, fallbackEnabled: false, fallbackModels: [`openai:${HAIKU}`] }],
    ['unknown provider', { allowedModels: ['evil:model'], fallbackEnabled: false }],
    ['Gemini allowed model', { allowedModels: ['gemini:gemini-3.5-flash-lite'], fallbackEnabled: false }],
    ['local fallback model', { allowedModels: null, fallbackEnabled: true, fallbackModels: ['local:llama3.1'] }],
    ['unbounded ceiling', { allowedModels: null, fallbackEnabled: false, maxCostPerRequestMicrousd: -5 }],
  ])('rejects %s and stores nothing', async (_name, body) => {
    const admin = await signIn('admin')
    expect((await call(POLICY.PUT, URL, 'PUT', admin.token, body)).status).toBe(400)
    expect(tables.ai_model_policies).toHaveLength(0)
  })

  test('a failing store is reported as an error, not as success', async () => {
    const admin = await signIn('admin')
    failTables.add('ai_model_policies')
    expect((await call(POLICY.PUT, URL, 'PUT', admin.token, valid)).status).toBe(500)
  })

  test('an unreadable policy surfaces as 503 on read', async () => {
    const { token } = await signIn('member')
    failTables.add('ai_model_policies')
    expect((await call(POLICY.GET, URL, 'GET', token)).status).toBe(503)
  })

  test('unauthenticated and API-token callers cannot reach it (session login only)', async () => {
    expect((await call(POLICY.GET, URL, 'GET', null)).status).toBe(401)
    expect((await call(POLICY.PUT, URL, 'PUT', null, valid)).status).toBe(401)
    const raw = `lf_live_${'z'.repeat(44)}`
    const { createHash } = await import('node:crypto')
    const admin = await signIn('admin')
    tables.api_tokens.push({ id: 'tok', org_id: 'org-a', user_id: admin.userId, scopes: ['workflows:write', 'projects:write', 'credentials:write'], token_hash: createHash('sha256').update(raw).digest('hex'), expires_at: null, revoked_at: null })
    expect((await call(POLICY.PUT, URL, 'PUT', raw, valid)).status).toBe(403)
    expect(tables.ai_model_policies).toHaveLength(0)
  })
})
