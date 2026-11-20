import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createDelegationTool } from '@/services/agent-delegation'
import { runReActLoop } from '@/services/ai-orchestrator'
import { AGENT_RUN_DEADLINE_MS } from '@/services/agent-run-limits'
import { createFakeDb, startSessionAuth, type Tables } from './session-route-fixture'
import { isProviderApiPath, mockProviderDns } from './provider-test-dns'

mockProviderDns()

// Failure behaviour of the real agent route and loop: provider outages and garbage replies, cancellation,
// and a sub-agent failing while its sibling succeeds. In every case: a clean error (no provider body, no key),
// the run recorded as failed, nothing left reserved or running, and no further provider calls.

const KEY = 'sk-test-LEAKCHECK-123456'
const tables: Tables = {}
const settlementLog: Array<Record<string, any>> = []
const fake = createFakeDb(tables, {
  rpc: (name, args) => {
    if (name === 'reserve_ai_run_budget_with_attribution') {
      tables.ai_budget_reservations.push({ org_id: args.p_org_id, run_id: args.p_run_id, reserved_tokens: args.p_requested_tokens, status: 'reserved', operation: args.p_operation, provider: args.p_provider, model: args.p_model, created_at: new Date().toISOString() })
      return { data: [{ allowed: true, daily_limit: 1_000_000, used_tokens: 10, remaining_tokens: 999_990 }], error: null }
    }
    if (name === 'get_ai_pricing_profile') return { data: [], error: null }
    if (name === 'record_ai_run_pending_settlement') { settlementLog.push(args); return { data: true, error: null } }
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
let script: Array<Record<string, unknown> | ((init?: RequestInit) => Response | Promise<Response>)> = []
let providerCalls = 0
let interruptAgentRunBeforeFinish = false
let afterCall: Array<() => void> = []
let auth: Awaited<ReturnType<typeof startSessionAuth>>
let AGENT_POST: (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>

const toolTurn = (name: string, args: string, content = 'PRIVATE-THOUGHT') => ({ id: 'c', choices: [{ message: { content, tool_calls: [{ id: `t${Math.random()}`, type: 'function', function: { name, arguments: args } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
const answerTurn = (text: string) => ({ id: 'c', choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })

beforeAll(async () => {
  auth = await startSessionAuth()
  const from = (table: string) => {
    const builder = fake.from(table)
    if (table === 'agent_runs') {
      const update = builder.update.bind(builder)
      builder.update = (row: Record<string, unknown>) => {
        if (interruptAgentRunBeforeFinish && row.status === 'completed') {
          const active = tables.agent_runs.find(item => item.status === 'running')
          if (active) Object.assign(active, { status: 'failed', error_code: 'RUN_INTERRUPTED', finished_at: new Date().toISOString() })
          interruptAgentRunBeforeFinish = false
        }
        return update(row)
      }
    }
    return builder
  }
  ;(supabaseAdmin as any).from = from
  ;(supabaseAdmin as any).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isProviderApiPath(input, '/v1/chat/completions')) return original.fetch(input, init)
    providerCalls++
    const next = script.shift() ?? answerTurn('done')
    const hook = afterCall.shift(); if (hook) hook()
    if (typeof next === 'function') return (next as (init?: RequestInit) => Response | Promise<Response>)(init)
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
  Object.assign(tables, { profiles: [], organization_members: [], ai_model_policies: [], ai_agent_settings: [], agent_runs: [], agent_tool_actions: [], ai_budget_reservations: [], audit_logs: [], api_tokens: [], projects: [] })
  script = []; providerCalls = 0; interruptAgentRunBeforeFinish = false; afterCall = []; settlementLog.splice(0)
})



let userCounter = 0
async function signIn() {
  const userId = `fail-user-${++userCounter}`
  tables.profiles.push({ id: userId, org_id: 'org-a', email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: 'org-a', user_id: userId, status: 'active', role: 'owner', email: `${userId}@example.com` })
  return { userId, token: await auth.mint(userId) }
}
const post = (token: string, signal?: AbortSignal) => AGENT_POST(new NextRequest('https://app.test/api/v1/ai/agent/run', {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, signal,
  body: JSON.stringify({ provider: 'openai', model: 'gpt-4o', apiKey: KEY, userMessage: 'hello', maxTokens: 500, maxIterations: 4 }),
}), { params: Promise.resolve({}) })
const json = (status: number, body: unknown) => () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

async function expectCleanFailure(res: Response, userId: string, opts: { status?: number } = {}) {
  const text = await res.text()
  expect(res.status).toBeGreaterThanOrEqual(opts.status ?? 400)
  expect(text).not.toContain(KEY)
  expect(text).not.toContain('PROVIDER-INTERNALS')
  expect(text).not.toMatch(/<html|stack|at \w+ \(/i)
  const run = tables.agent_runs.find(row => row.user_id === userId)!
  expect(run.status).toBe('failed')
  expect(tables.ai_budget_reservations.every(row => row.status !== 'reserved')).toBe(true)
  expect(tables.agent_runs.some(row => row.status === 'running')).toBe(false)
  return { run, text }
}

describe('malformed provider replies', () => {
  const cases: Array<[string, () => Response | Promise<Response>]> = [
    ['HTML instead of JSON', json(200, '<html>PROVIDER-INTERNALS gateway page</html>')],
    ['an empty body', json(200, '')],
    ['no choices', json(200, { id: 'c', choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })],
    ['a null message', json(200, { id: 'c', choices: [{ message: null, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })],
    ['a provider error object with a 200 status', json(200, { error: { message: `PROVIDER-INTERNALS bad key ${KEY}` } })],
    ['a 500 that echoes the key', json(500, { error: { message: `PROVIDER-INTERNALS invalid api key ${KEY}` } })],
    ['a 401 that echoes the key', json(401, { error: { message: `PROVIDER-INTERNALS Incorrect API key provided: ${KEY}` } })],
  ]
  for (const [name, reply] of cases) {
    test(`${name}: clean failure, nothing leaked, nothing left open`, async () => {
      const { token, userId } = await signIn()
      script = [reply]
      const res = await post(token)
      await expectCleanFailure(res, userId)
      expect(providerCalls).toBe(1)
    })
  }
  test('a model that answers with nothing and calls no tool does not crash the run', async () => {
    const { token, userId } = await signIn()
    script = [{ id: 'c', choices: [{ message: { content: null }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }]
    const res = await post(token)
    expect([200, 500]).toContain(res.status)
    expect(tables.agent_runs.some(row => row.status === 'running')).toBe(false)
    expect(tables.ai_budget_reservations.every(row => row.status !== 'reserved')).toBe(true)
    void userId
  })
  test('malformed tool-call arguments become an error the model can see, and the run goes on', async () => {
    const { token } = await signIn()
    script = [toolTurn('nope', '{broken json'), toolTurn('nope', '[1,2,3]'), toolTurn('nope', 'null'), { id: 'c', choices: [{ message: { content: 'finished' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }]
    const res = await AGENT_POST(new NextRequest('https://app.test/api/v1/ai/agent/run', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ provider: 'openai', model: 'gpt-4o', apiKey: KEY, userMessage: 'hello', maxTokens: 500, maxIterations: 6 }) }), { params: Promise.resolve({}) })
    expect(res.status).toBe(200)
    expect(providerCalls).toBe(4)
  })
  test('a provider that never stops asking for tools ends at the iteration limit, not forever', async () => {
    const { token, userId } = await signIn()
    script = Array.from({ length: 10 }, () => toolTurn('nope', '{}'))
    const res = await post(token)
    await expectCleanFailure(res, userId, { status: 500 })
    expect(providerCalls).toBeLessThanOrEqual(4)
  })
})

describe('a run that fails part-way still records the requests that reached the provider', () => {
  const withRequestId = (id: string, requestId: string, body: Record<string, unknown>) => () => new Response(JSON.stringify({ ...body, id }), { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': requestId } })
  test('the first request\'s ids are settled with the failure; no tokens are claimed', async () => {
    const { token, userId } = await signIn()
    script = [withRequestId('chatcmpl_main_part', 'req_main_part', toolTurn('no_such_tool', '{}')), json(500, { error: { message: 'PROVIDER-INTERNALS down' } })]
    const res = await post(token)
    await expectCleanFailure(res, userId)
    expect(providerCalls).toBe(2)
    expect(settlementLog).toHaveLength(1)
    expect(settlementLog[0].p_status).toBe('failed')
    expect(settlementLog[0].p_actual_tokens).toBe(0)
    expect(settlementLog[0].p_usage.providerRequestIds).toEqual(expect.arrayContaining(['chatcmpl_main_part', 'req_main_part']))
  })
  test('a run whose first request fails records no request ids', async () => {
    const { token, userId } = await signIn()
    script = [json(500, { error: { message: 'PROVIDER-INTERNALS down' } })]
    await expectCleanFailure(await post(token), userId)
    expect(settlementLog.every(call => (call.p_usage.providerRequestIds ?? []).length === 0)).toBe(true)
  })
})

describe('recovery fencing', () => {
  test('a late root response cannot overwrite a recovery sweep interruption and is settled as failed', async () => {
    const { token, userId } = await signIn()
    script = [answerTurn('late answer after recovery')]
    interruptAgentRunBeforeFinish = true
    const res = await post(token)
    expect(res.status).toBe(500)
    const row = tables.agent_runs.find(item => item.user_id === userId)!
    expect(row).toMatchObject({ status: 'failed', error_code: 'RUN_INTERRUPTED' })
    expect(row.finished_at).toBeTruthy()
    expect(settlementLog).toHaveLength(1)
    expect(settlementLog[0].p_status).toBe('failed')
    expect(settlementLog[0].p_usage.providerRequestIds).toEqual(expect.arrayContaining(['chatcmpl_1']))
  })
})

describe('cancellation', () => {
  test('a request cancelled during an in-flight provider call aborts the HTTP request and leaves nothing open', async () => {
    const { token, userId } = await signIn()
    const controller = new AbortController()
    script = [async init => await new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal
      if (!signal) return reject(new Error('provider request did not receive an abort signal'))
      const abort = () => reject(signal.reason ?? new Error('provider request aborted'))
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
      queueMicrotask(() => controller.abort())
    })]
    const res = await post(token, controller.signal)
    const { run } = await expectCleanFailure(res, userId)
    expect(providerCalls).toBe(1)
    expect(run.error_code).toBe('AGENT_CANCELLED')
    expect((run.trace as any).stopReason).toBe('cancelled')
  })
  test('a run that outlives the overall deadline is stopped before its next provider call', async () => {
    const { token, userId } = await signIn()
    const realNow = Date.now
    script = [json(200, toolTurn('nope', '{}')), json(200, { id: 'c', choices: [{ message: { content: 'late' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })]
    afterCall = [() => { Date.now = () => realNow() + AGENT_RUN_DEADLINE_MS + 1000 }]
    let res: Response
    try { res = await post(token) } finally { Date.now = realNow }
    const { run, text } = await expectCleanFailure(res, userId, { status: 500 })
    expect(text).toContain('time limit')
    expect(providerCalls).toBe(1)
    expect(run.error_code).toBe('AGENT_DEADLINE')
    expect((run.trace as any).stopReason).toBe('deadline')
  })
  test('the run deadline aborts an in-flight provider request with the deadline error code', async () => {
    script = [async init => await new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal
      if (!signal) return reject(new Error('provider request did not receive an abort signal'))
      const abort = () => reject(signal.reason ?? new Error('provider request aborted'))
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
    })]
    const error = await runReActLoop({
      config: { provider: 'openai', model: 'gpt-4o', apiKey: KEY, maxTokens: 20 },
      systemPrompt: 'Be concise',
      userMessage: 'Answer',
      deadlineAt: Date.now() + 20,
    }).catch(value => value as Error & { code?: string })
    expect(providerCalls).toBe(1)
    expect(error).toMatchObject({ code: 'AGENT_DEADLINE' })
  })
  test('the deadline is a bounded, sensible length and the route passes both the cancel signal and the deadline', () => {
    expect(AGENT_RUN_DEADLINE_MS).toBeGreaterThanOrEqual(5 * 60_000)
    expect(AGENT_RUN_DEADLINE_MS).toBeLessThanOrEqual(30 * 60_000)
    const route = readFileSync('src/app/api/v1/ai/agent/run/route.ts', 'utf8')
    expect(route).toMatch(/tokenCeiling: requestedBudgetTokens \+ 256,[^]*signal: req\.signal,\s*deadlineAt: runDeadlineAt,/)
  })
})

describe('partial multi-agent failure', () => {
  const usage = { promptTokens: 1, completionTokens: 1, totalTokens: 5, cacheReadInputTokens: 0, cacheWrite5mInputTokens: 0, cacheWrite1hInputTokens: 0, cacheWrite30mInputTokens: 0, cacheWrite12hInputTokens: 0, usageReported: true, providerRequestIds: [], pricingRegion: null, pricingTier: null, pricingRateType: null }
  function tree(runChild: (p: { userMessage: string }) => Promise<unknown>) {
    const settled: Array<{ id: string; status: string; tokens: number }> = []
    const started: string[] = []; const finished: Array<[string, string]> = []
    const tool = createDelegationTool({
      parentRunId: 'root', depth: 0, config: { provider: 'openai', model: 'gpt-4o', apiKey: KEY } as never, grantableTools: [],
      reserveBudget: async () => true,
      settleBudget: async (id: string, tokens: number, status: 'completed' | 'failed') => { settled.push({ id, status, tokens }) },
      onChildStarted: (r: { childRunId: string }) => { started.push(r.childRunId) },
      onChildFinished: (r: { childRunId: string }, o: { status: string }) => { finished.push([r.childRunId, o.status]) },
      runChild: runChild as never,
    } as never)!
    return { tool, settled, started, finished }
  }
  test('one child fails and its sibling succeeds: each is settled on its own, the parent sees both results', async () => {
    const { tool, settled, started, finished } = tree(async (p) => { if (p.userMessage.includes('bad')) throw new Error(`PROVIDER-INTERNALS ${KEY}`); return { finalAnswer: 'good result', iterations: [], toolCalls: [], totalTokens: usage } })
    const [a, b] = await Promise.all([tool.execute({ task: 'bad task' }), tool.execute({ task: 'good task' })]) as Array<{ status: string; summary: string }>
    expect(a.status).toBe('failed')
    expect(JSON.stringify(a)).not.toContain(KEY)
    expect(JSON.stringify(a)).not.toContain('PROVIDER-INTERNALS' + ' ' + KEY)
    expect(b).toMatchObject({ status: 'completed', summary: 'good result' })
    expect(settled.map(s => s.status).sort()).toEqual(['completed', 'failed'])
    expect(settled.find(s => s.status === 'failed')!.tokens).toBe(0)
    expect(started.length).toBe(2)
    expect(finished.map(f => f[1]).sort()).toEqual(['completed', 'failed'])
  })
  test('a child that never returns is stopped by its deadline and settled as failed', async () => {
    const { tool, settled } = tree(async (p: any) => { await new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('Agent run exceeded its time limit'), { code: 'AGENT_DEADLINE' })), 5)); return p })
    const out = await tool.execute({ task: 'slow' }) as { status: string; code?: string }
    expect(out).toMatchObject({ status: 'failed', code: 'AGENT_DEADLINE' })
    expect(settled).toHaveLength(1)
    expect(settled[0].status).toBe('failed')
  })
  test('a provenance failure fails closed even when budget settlement also errors', async () => {
    const tool = createDelegationTool({
      parentRunId: 'root', depth: 0, config: { provider: 'openai', model: 'gpt-4o', apiKey: KEY } as never, grantableTools: [],
      reserveBudget: async () => true, settleBudget: async () => { throw new Error('db down') },
      onChildFinished: async () => { throw new Error('db down') },
      runChild: (async () => ({ finalAnswer: 'still here', iterations: [], toolCalls: [], totalTokens: usage })) as never,
    } as never)!
    expect(await tool.execute({ task: 'x' })).toMatchObject({ status: 'failed', code: 'DELEGATION_PROVENANCE_UNAVAILABLE' })
  })
  test('a cancelled run starts no new sub-agents', async () => {
    const controller = new AbortController(); controller.abort()
    let ran = 0
    const tool = createDelegationTool({
      parentRunId: 'root', depth: 0, config: { provider: 'openai', model: 'gpt-4o', apiKey: KEY } as never, grantableTools: [], signal: controller.signal,
      reserveBudget: async () => true, settleBudget: async () => {}, runChild: (async () => { ran++; return {} }) as never,
    } as never)!
    expect(await tool.execute({ task: 'x' })).toMatchObject({ status: 'refused', code: 'AGENT_CANCELLED' })
    expect(ran).toBe(0)
  })
  test('when the reservation fails the child never runs and nothing needs settling', async () => {
    let ran = 0; const settled: string[] = []
    const tool = createDelegationTool({
      parentRunId: 'root', depth: 0, config: { provider: 'openai', model: 'gpt-4o', apiKey: KEY } as never, grantableTools: [],
      reserveBudget: async () => { throw new Error('budget db down') }, settleBudget: async (id: string) => { settled.push(id) }, runChild: (async () => { ran++; return {} }) as never,
    } as never)!
    expect(await tool.execute({ task: 'x' })).toMatchObject({ status: 'refused', code: 'AI_BUDGET_UNAVAILABLE' })
    expect(ran).toBe(0); expect(settled).toEqual([])
  })
})
