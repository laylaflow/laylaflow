import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { runReActLoop, type ToolDef } from '@/services/ai-orchestrator'
import { createTraceRecorder, safeArgKeys, stopReasonFor, TRACE_MAX_STEPS } from '@/services/agent-run-trace'
import { createFakeDb, startSessionAuth, type Tables } from './session-route-fixture'
import { isProviderApiPath, mockProviderDns } from './provider-test-dns'

mockProviderDns()

// The decision trail must describe what the agent did without ever holding what it was told, asked or answered.

const SECRETS = ['S3CR3T-ARG', 'sk-live-ABC123', 'hunter2', 'sk-final-answer', 'PRIVATE-THOUGHT', 'TOOL-RESULT-SECRET']
const expectNoSecrets = (value: unknown) => { const text = JSON.stringify(value); for (const secret of SECRETS) expect(text).not.toContain(secret) }

const tables: Tables = {}
const fake = createFakeDb(tables, {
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
let auth: Awaited<ReturnType<typeof startSessionAuth>>
let AGENT_POST: (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
let RUNS_GET: (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>

const toolTurn = (name: string, args: string, content = 'PRIVATE-THOUGHT') => ({ id: 'c', choices: [{ message: { content, tool_calls: [{ id: `t${Math.random().toString(36).slice(2)}`, type: 'function', function: { name, arguments: args } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
const answerTurn = (text: string) => ({ id: 'c', choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isProviderApiPath(input, '/v1/chat/completions')) return original.fetch(input, init)
    const next = script.shift() ?? answerTurn('done')
    return new Response(JSON.stringify(next), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  AGENT_POST = (await import('@/app/api/v1/ai/agent/run/route')).POST as unknown as typeof AGENT_POST
  RUNS_GET = (await import('@/app/api/v1/ai/agent/runs/route')).GET as unknown as typeof RUNS_GET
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
  script = []
})

describe('the trace recorder', () => {
  test('records shapes only and never values', () => {
    const recorder = createTraceRecorder()
    recorder.onStep({ kind: 'tool', tool: 'lookup', argKeys: ['query', 'token'], outcome: 'ok', resultChars: 120, reasoningChars: 40 })
    recorder.onStep({ kind: 'answer', answerChars: 300 })
    const trace = recorder.build({ stopReason: 'answered', usageReported: true })
    expect(trace).toEqual({
      version: 1, droppedSteps: 0, stopReason: 'answered', uncertainty: [],
      steps: [
        { step: 1, kind: 'tool', tool: 'lookup', argKeys: ['query', 'token'], outcome: 'ok', resultChars: 120, reasoningChars: 40 },
        { step: 2, kind: 'answer', answerChars: 300 },
      ],
    })
  })
  test('untrusted names are reduced to safe identifiers', () => {
    expect(safeArgKeys(['ok_key', 'has space', 'sk-live-ABC123-this-key-is-far-too-long-to-be-a-field-name', 5, 'ok_key', '<script>'])).toEqual(['ok_key', '(other)'])
    const recorder = createTraceRecorder()
    recorder.onStep({ kind: 'tool', tool: 'tool with sk-live-ABC123 in the name', argKeys: [], outcome: 'unknown_tool' })
    expect(recorder.build({ stopReason: 'error' }).steps[0].tool).toBe('(invalid name)')
  })
  test('uncertainty is a fixed vocabulary derived from what happened', () => {
    const recorder = createTraceRecorder()
    recorder.onStep({ kind: 'tool', tool: 'a', argKeys: [], outcome: 'error', truncated: true })
    recorder.onStep({ kind: 'tool', tool: 'b', argKeys: [], outcome: 'unknown_tool' })
    recorder.onStep({ kind: 'answer', answerChars: 5 })
    const trace = recorder.build({ stopReason: 'answered', usageReported: false, attempts: [{ provider: 'openai', model: 'm', role: 'fallback', outcome: 'succeeded' }] })
    expect(trace.uncertainty.sort()).toEqual(['answered_after_tool_error', 'fallback_model_used', 'tool_error', 'truncated_result', 'unknown_tool', 'usage_not_reported'])
  })
  test('a run that never answered says so', () => {
    expect(createTraceRecorder().build({ stopReason: 'max_iterations' }).uncertainty).toEqual(['no_answer'])
  })
  test('an ambiguous provider outcome is recorded without storing provider text', () => {
    const trace = createTraceRecorder().build({ stopReason: 'error', attempts: [{ provider: 'openai', model: 'gpt-6.1-sol', role: 'primary', outcome: 'failed', code: 'PROVIDER_OUTCOME_UNKNOWN' }] })
    expect(trace.uncertainty).toContain('provider_outcome_unknown')
    expect(JSON.stringify(trace)).not.toContain('provider message')
  })
  test('steps are capped and the overflow is counted', () => {
    const recorder = createTraceRecorder()
    for (let i = 0; i < TRACE_MAX_STEPS + 7; i++) recorder.onStep({ kind: 'tool', tool: 't', argKeys: [], outcome: 'ok' })
    const trace = recorder.build({ stopReason: 'answered' })
    expect(trace.steps.length).toBe(TRACE_MAX_STEPS)
    expect(trace.droppedSteps).toBe(7)
  })
  test('stop reasons come from codes, never from message text', () => {
    expect(stopReasonFor(Object.assign(new Error('x'), { code: 'AGENT_MAX_ITERATIONS' }))).toBe('max_iterations')
    expect(stopReasonFor(Object.assign(new Error('x'), { code: 'AGENT_DEADLINE' }))).toBe('deadline')
    expect(stopReasonFor(Object.assign(new Error('x'), { code: 'AGENT_CANCELLED' }))).toBe('cancelled')
    expect(stopReasonFor(Object.assign(new Error('x'), { code: 'AGENT_TOKEN_BUDGET' }))).toBe('token_budget')
    expect(stopReasonFor(new Error('Agent exceeded the maximum tool-call limit'))).toBe('tool_limit')
    expect(stopReasonFor(new Error('password=hunter2'))).toBe('error')
    expect(stopReasonFor(new Error('whatever'), true)).toBe('budget_refused')
  })
})

describe('the real loop reports steps without leaking', () => {
  test('ok, failing, unknown and malformed tool calls, then an answer that holds a secret', async () => {
    const tools: ToolDef[] = [
      { name: 'lookup', description: 'd', parameters: { type: 'object', properties: {} }, execute: async () => ({ note: 'TOOL-RESULT-SECRET' }) },
      { name: 'boom', description: 'd', parameters: { type: 'object', properties: {} }, execute: async () => { throw new Error('connection failed password=hunter2') } },
      { name: 'big', description: 'd', parameters: { type: 'object', properties: {} }, execute: async () => ({ blob: 'x'.repeat(70_000) }) },
    ]
    script = [
      toolTurn('lookup', JSON.stringify({ query: 'S3CR3T-ARG', page: 2 })),
      toolTurn('boom', JSON.stringify({ a: 1 })),
      toolTurn('nope', JSON.stringify({ x: 1 })),
      toolTurn('big', '{}'),
      answerTurn('the key is sk-final-answer'),
    ]
    const recorder = createTraceRecorder()
    const result = await runReActLoop({ config: { provider: 'openai', model: 'gpt-4o', apiKey: 'k' } as any, systemPrompt: 's', userMessage: 'u', maxIterations: 8, tools, onStep: recorder.onStep })
    expect(result.finalAnswer).toContain('sk-final-answer')
    const trace = recorder.build({ stopReason: 'answered', usageReported: result.totalTokens.usageReported })
    expect(trace.steps.map(step => [step.kind, step.tool, step.outcome])).toEqual([
      ['tool', 'lookup', 'ok'], ['tool', 'boom', 'error'], ['tool', 'nope', 'unknown_tool'], ['tool', 'big', 'ok'], ['answer', undefined, undefined],
    ])
    expect(trace.steps[0].argKeys).toEqual(['query', 'page'])
    expect(trace.steps[3].truncated).toBe(true)
    expect(trace.steps[0].reasoningChars).toBe('PRIVATE-THOUGHT'.length)
    expect(trace.uncertainty).toEqual(expect.arrayContaining(['tool_error', 'unknown_tool', 'truncated_result', 'answered_after_tool_error']))
    expectNoSecrets(trace)
  })
  test('a failing observer never changes the run', async () => {
    script = [answerTurn('fine')]
    const result = await runReActLoop({ config: { provider: 'openai', model: 'gpt-4o', apiKey: 'k' } as any, systemPrompt: 's', userMessage: 'u', onStep: () => { throw new Error('observer broke') } })
    expect(result.finalAnswer).toBe('fine')
  })
})

describe('the agent run route stores the trail on the run', () => {
  let userCounter = 0
  async function signIn(role: 'owner' | 'member') {
    const userId = `trace-user-${++userCounter}`
    tables.profiles.push({ id: userId, org_id: 'org-a', email: `${userId}@example.com` })
    tables.organization_members.push({ org_id: 'org-a', user_id: userId, status: 'active', role, email: `${userId}@example.com` })
    return { userId, token: await auth.mint(userId) }
  }
  const post = (token: string, extra: Record<string, unknown> = {}) => AGENT_POST(new NextRequest('https://app.test/api/v1/ai/agent/run', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ provider: 'openai', model: 'gpt-4o', apiKey: 'sk-test', userMessage: 'hello S3CR3T-ARG', maxTokens: 500, maxIterations: 3, ...extra }),
  }), { params: Promise.resolve({}) })

  test('a completed run keeps its trail, and the history endpoint returns it', async () => {
    const { token, userId } = await signIn('owner')
    script = [toolTurn('nope', JSON.stringify({ query: 'S3CR3T-ARG' })), answerTurn('all done sk-final-answer')]
    const res = await post(token)
    expect(res.status).toBe(200)
    const run = tables.agent_runs.find(row => row.user_id === userId)!
    const trace = run.trace as any
    expect(trace.stopReason).toBe('answered')
    expect(trace.steps.map((s: any) => s.kind)).toEqual(['tool', 'answer'])
    expect(trace.steps[0]).toMatchObject({ tool: 'nope', argKeys: [], outcome: 'unknown_tool' })
    expectNoSecrets(trace)
    const history = await RUNS_GET(new NextRequest('https://app.test/api/v1/ai/agent/runs', { headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve({}) })
    const body = await history.json() as { data: Array<{ id: string; trace: unknown }> }
    expect(body.data.find(item => item.id === run.id)?.trace).toEqual(trace)
  })
  test('a run that hits its iteration limit keeps what it did and why it stopped', async () => {
    const { token, userId } = await signIn('owner')
    script = [toolTurn('nope', '{"a":1}'), toolTurn('nope', '{"a":2}'), toolTurn('nope', '{"a":3}')]
    const res = await post(token, { maxIterations: 2 })
    expect(res.status).toBeGreaterThanOrEqual(500)
    const trace = tables.agent_runs.find(row => row.user_id === userId)!.trace as any
    expect(trace.stopReason).toBe('max_iterations')
    expect(trace.steps.length).toBe(2)
    expect(trace.uncertainty).toContain('no_answer')
    expectNoSecrets(trace)
  })
})

describe('where the trail is written', () => {
  test('migration 0084 bounds the column and the audit only writes it when given', () => {
    const sql = readFileSync('supabase/migrations/0084_agent_run_trace.sql', 'utf8')
    expect(sql).toMatch(/jsonb_array_length\(trace->'steps'\) <= 40/)
    expect(sql).toMatch(/pg_column_size\(trace\) <= 16384/)
    // The in-memory database ignores column lists, so the history endpoint's select is checked in the source.
    expect(readFileSync('src/app/api/v1/ai/agent/runs/route.ts', 'utf8')).toMatch(/\.select\('[^']*\berror_code, trace, started_at/)
    expect(readFileSync('src/services/agent-run-audit.ts', 'utf8')).toMatch(/params\.trace \? \{ trace: params\.trace \} : \{\}/)
  })
})
