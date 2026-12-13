import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { runReActLoop } from '@/services/ai-orchestrator'
import { stopReasonFor } from '@/services/agent-run-trace'
import { AiModelPolicyRefusedError } from '@/services/ai-model-gate'
import { describeTrace } from '@/lib/agent-run-trace-view'
import { createFakeDb, startSessionAuth, type Tables } from './session-route-fixture'
import { isProviderApiPath, mockProviderDns } from './provider-test-dns'

mockProviderDns()

// The model policy is read again before every model request after the first, so a change made while a run
// is working (or a policy that cannot be read) stops it before the next provider call.

const tables: Tables = {}
let failPolicy = false
const fake = createFakeDb(tables, {
  failure: (table) => (failPolicy && table === 'ai_model_policies' ? { message: 'policy table unavailable' } : null),
  rpc: (name, args) => {
    if (name === 'reserve_ai_run_budget_with_attribution') {
      tables.ai_budget_reservations.push({ org_id: args.p_org_id, run_id: args.p_run_id, reserved_tokens: args.p_requested_tokens, status: 'reserved', operation: args.p_operation, provider: args.p_provider, model: args.p_model, created_at: new Date().toISOString() })
      return { data: [{ allowed: true, daily_limit: 1_000_000, used_tokens: 10, remaining_tokens: 999_990 }], error: null }
    }
    if (name === 'get_ai_month_usage') return { data: 0, error: null }
    if (name === 'get_ai_pricing_profile') return { data: [], error: null }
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
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc, fetch: globalThis.fetch }
let script: Array<Record<string, unknown>> = []
let providerCalls = 0
let afterCall: Array<() => void> = []
let auth: Awaited<ReturnType<typeof startSessionAuth>>
let AGENT_POST: (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>

const toolTurn = (name: string, args: string, content = 'PRIVATE-THOUGHT') => ({ id: 'c', choices: [{ message: { content, tool_calls: [{ id: `t${Math.random().toString(36).slice(2)}`, type: 'function', function: { name, arguments: args } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
const answerTurn = (text: string) => ({ id: 'c', choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isProviderApiPath(input, '/v1/chat/completions')) return original.fetch(input, init)
    providerCalls++
    const next = script.shift() ?? answerTurn('done')
    const hook = afterCall.shift(); if (hook) hook()
    return new Response(JSON.stringify(next), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  AGENT_POST = (await import('@/app/api/v1/ai/agent/run/route')).POST as unknown as typeof AGENT_POST
})
afterAll(() => {
  auth.stop()
  ;(supabaseAdmin as any).from = original.from
  ;(supabaseAdmin as any).rpc = original.rpc
  globalThis.fetch = original.fetch
})
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { organizations: [{ id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }], profiles: [], organization_members: [], ai_model_policies: [], ai_agent_settings: [], agent_runs: [], agent_tool_actions: [], ai_budget_reservations: [], audit_logs: [], api_tokens: [], projects: [] })
  script = []; providerCalls = 0; afterCall = []
})


const policyRow = (over: Record<string, unknown> = {}) => ({ org_id: 'org-a', allowed_models: null, fallback_enabled: false, fallback_models: [], max_cost_per_request_microusd: null, allowed_embedding_models: null, ...over })
let userCounter = 0
async function signIn() {
  const userId = `policy-user-${++userCounter}`
  tables.profiles.push({ id: userId, org_id: 'org-a', email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: 'org-a', user_id: userId, status: 'active', role: 'owner', email: `${userId}@example.com` })
  return { userId, token: await auth.mint(userId) }
}
const post = (token: string, extra: Record<string, unknown> = {}) => AGENT_POST(new NextRequest('https://app.test/api/v1/ai/agent/run', {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
  body: JSON.stringify({ provider: 'openai', model: 'gpt-4o', apiKey: 'sk-test', userMessage: 'hello', maxTokens: 500, maxIterations: 4, ...extra }),
}), { params: Promise.resolve({}) })

describe('policy changes during a run (real route, real loop)', () => {
  test('a policy that forbids the model after the first step stops the run before the next provider call', async () => {
    const { token, userId } = await signIn()
    tables.ai_model_policies.push(policyRow({ allowed_models: ['openai:gpt-4o'] }))
    script = [toolTurn('nope', '{"a":1}'), answerTurn('should never be asked for')]
    afterCall = [() => { tables.ai_model_policies[0] = policyRow({ allowed_models: ['openai:gpt-4o-mini'] }) }]
    const res = await post(token)
    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body.code).toBe('AI_MODEL_NOT_ALLOWED')
    expect(body.error).toContain('stopped before its next model call')
    expect(providerCalls).toBe(1)
    const run = tables.agent_runs.find(row => row.user_id === userId)!
    expect(run.status).toBe('failed')
    expect(run.error_code).toBe('AI_MODEL_NOT_ALLOWED')
    expect((run.trace as any).stopReason).toBe('policy_refused')
    expect(tables.ai_budget_reservations.every(row => row.status !== 'reserved')).toBe(true)
  })
  test('a policy created mid-run (none at the start) also stops it', async () => {
    const { token } = await signIn()
    script = [toolTurn('nope', '{"a":1}'), answerTurn('never')]
    afterCall = [() => { tables.ai_model_policies.push(policyRow({ allowed_models: ['openai:gpt-4o-mini'] })) }]
    const res = await post(token)
    expect(res.status).toBe(403)
    expect(providerCalls).toBe(1)
  })
  test('a cost ceiling lowered mid-run stops it with the cost message', async () => {
    const { token } = await signIn()
    tables.ai_model_policies.push(policyRow())
    script = [toolTurn('nope', '{"a":1}'), answerTurn('never')]
    afterCall = [() => { tables.ai_model_policies[0] = policyRow({ max_cost_per_request_microusd: 1 }) }]
    const res = await post(token)
    expect(res.status).toBe(403)
    expect(['AI_MODEL_OVER_COST_CEILING', 'AI_MODEL_UNPRICED']).toContain((await res.json()).code)
    expect(providerCalls).toBe(1)
  })
  test('a policy that becomes unreadable mid-run stops it closed with a 503', async () => {
    const { token, userId } = await signIn()
    tables.ai_model_policies.push(policyRow())
    script = [toolTurn('nope', '{"a":1}'), answerTurn('never')]
    afterCall = [() => { failPolicy = true }]
    const res = await post(token)
    failPolicy = false
    expect(res.status).toBe(503)
    expect((await res.json()).code).toBe('AI_MODEL_POLICY_UNAVAILABLE')
    expect(providerCalls).toBe(1)
    expect((tables.agent_runs.find(row => row.user_id === userId)!.trace as any).stopReason).toBe('policy_refused')
  })
  test('an unchanged policy lets a multi-step run finish normally', async () => {
    const { token } = await signIn()
    tables.ai_model_policies.push(policyRow({ allowed_models: ['openai:gpt-4o'] }))
    script = [toolTurn('nope', '{"a":1}'), toolTurn('nope', '{"a":2}'), answerTurn('all done')]
    const res = await post(token)
    expect(res.status).toBe(200)
    expect(providerCalls).toBe(3)
  })
  test('no policy at all: a multi-step run is unaffected', async () => {
    const { token } = await signIn()
    script = [toolTurn('nope', '{"a":1}'), answerTurn('all done')]
    expect((await post(token)).status).toBe(200)
    expect(providerCalls).toBe(2)
  })
  test('a policy refusal is never retried on a fallback model', async () => {
    const { token } = await signIn()
    tables.ai_model_policies.push(policyRow({ allowed_models: ['openai:gpt-4o', 'openai:gpt-4o-mini'], fallback_enabled: true, fallback_models: ['openai:gpt-4o-mini'] }))
    script = [toolTurn('nope', '{"a":1}'), answerTurn('never')]
    afterCall = [() => { tables.ai_model_policies[0] = policyRow({ allowed_models: ['openai:gpt-4o-mini'], fallback_enabled: true, fallback_models: ['openai:gpt-4o-mini'] }) }]
    const res = await post(token)
    expect(res.status).toBe(403)
    expect(providerCalls).toBe(1)
  })
})

describe('the loop hook and the trail wording', () => {
  test('the hook runs before every request after the first, never before the first, and stops the run when it throws', async () => {
    const seen: number[] = []
    script = [toolTurn('nope', '{}'), toolTurn('nope', '{}'), answerTurn('ok')]
    const result = await runReActLoop({ config: { provider: 'openai', model: 'gpt-4o', apiKey: 'k' } as any, systemPrompt: 's', userMessage: 'u', maxIterations: 5, beforeProviderCall: async (i) => { seen.push(i) } })
    expect(result.finalAnswer).toBe('ok')
    expect(seen).toEqual([1, 2])
    providerCalls = 0; script = [toolTurn('nope', '{}'), answerTurn('never')]
    const refused = new AiModelPolicyRefusedError({ status: 403, code: 'AI_MODEL_NOT_ALLOWED', message: 'no' })
    await expect(runReActLoop({ config: { provider: 'openai', model: 'gpt-4o', apiKey: 'k' } as any, systemPrompt: 's', userMessage: 'u', beforeProviderCall: async () => { throw refused } })).rejects.toBe(refused)
    expect(providerCalls).toBe(1)
  })
  test('the stop reason is derived from the error type, not message text, and has plain wording', () => {
    expect(stopReasonFor(new AiModelPolicyRefusedError({ status: 403, code: 'AI_MODEL_NOT_ALLOWED', message: 'x' }))).toBe('policy_refused')
    expect(stopReasonFor(new Error('AI model policy refused'))).toBe('error')
    const view = describeTrace({ version: 1, droppedSteps: 0, stopReason: 'policy_refused', uncertainty: ['no_answer'], steps: [] })
    expect(view?.stop.label).toContain('model policy no longer allows this model')
    expect(view?.stop.ok).toBe(false)
  })
  test('the route wires the hook with the policy re-check and answers with the stable code', () => {
    const route = readFileSync('src/app/api/v1/ai/agent/run/route.ts', 'utf8')
    expect(route).toMatch(/beforeProviderCall: async \(\) => \{[^]*await assertModelStillAllowed\(/)
    expect(route).toContain('err instanceof AiModelPolicyRefusedError')
  })
})
