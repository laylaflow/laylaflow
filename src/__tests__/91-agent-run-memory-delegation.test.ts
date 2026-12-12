import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { runReActLoop, type ToolDef } from '@/services/ai-orchestrator'
import { buildRunDelegationTool } from '@/services/agent-run-extensions'
import { InMemoryTaskBoardStore } from '@/services/agent-task-board'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import { createMemoryTableFake } from './memory-db-fake'
import { isProviderApiPath, mockProviderDns } from './provider-test-dns'

mockProviderDns()

// Real agent-run route, real memory retrieval, real budget calls. Only the
// database (in memory) and the provider endpoint are replaced.

const tables: Tables = {}
const rpcLog: Array<{ name: string; args: Row }> = []
let failMemory = false
let failTable: string | null = null
const fake = createFakeDb(tables, {
  failure: (table) => (failTable === table ? { message: 'database unavailable' } : null),
  rpc: (name, args) => {
    rpcLog.push({ name, args })
    if (name === 'reserve_ai_run_budget_with_attribution') tables.ai_budget_reservations.push({ org_id: args.p_org_id, run_id: args.p_run_id, reserved_tokens: args.p_requested_tokens, status: 'reserved', operation: args.p_operation, provider: args.p_provider, model: args.p_model, created_at: new Date().toISOString() })
    if (name === 'reserve_ai_run_budget_with_attribution') return { data: [{ allowed: true, daily_limit: 1_000_000, used_tokens: 10, remaining_tokens: 999_990 }], error: null }
    if (name === 'get_ai_month_usage') return { data: 0, error: null }
    if (name === 'get_ai_pricing_profile') return { data: [], error: null }
    // The run records its settlement evidence before it finalizes (migration 0076).
    if (name === 'record_ai_run_pending_settlement') return { data: true, error: null }
    if (name === 'finalize_ai_run_cost_v3') return { data: true, error: null }
    return undefined
  },
})
const memoryFake = createMemoryTableFake(tables, { fail: () => failMemory })
let auth: Awaited<ReturnType<typeof startSessionAuth>>
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc, fetch: globalThis.fetch }
type H = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
let RUN: H
let providerBodies: Array<{ messages: Array<{ role: string; content: string }>; tools?: unknown }> = []
let script: Array<{ text?: string; toolCalls?: Array<{ name: string; args: unknown }> }> = []

const completion = (turn: { text?: string; toolCalls?: Array<{ name: string; args: unknown }> }, i: number) => ({
  id: `chatcmpl_${i}`,
  choices: [{ message: { content: turn.text ?? '', tool_calls: (turn.toolCalls ?? []).map((c, k) => ({ id: `call_${i}_${k}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) }, finish_reason: turn.toolCalls?.length ? 'tool_calls' : 'stop' }],
  usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
})

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = (table: string) => (table === 'agent_memories' ? memoryFake.from() : fake.from(table))
  ;(supabaseAdmin as any).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (isProviderApiPath(input, '/v1/embeddings')) {
      const texts = [].concat(JSON.parse(String(init?.body)).input)
      return new Response(JSON.stringify({ data: texts.map((_, index) => ({ index, embedding: Array.from({ length: 1536 }, (_v, i) => (i === index % 1536 ? 1 : 0)) })), usage: { prompt_tokens: texts.length, total_tokens: texts.length } }), { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'req_embed' } })
    }
    if (!isProviderApiPath(input, '/v1/chat/completions')) return original.fetch(input, init)
    providerBodies.push(JSON.parse(String(init?.body)))
    const turn = script[Math.min(providerBodies.length - 1, script.length - 1)] ?? { text: 'ok' }
    return new Response(JSON.stringify(completion(turn, providerBodies.length)), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  RUN = (await import('@/app/api/v1/ai/agent/run/route')).POST as unknown as H
})
afterAll(() => { auth.stop(); (supabaseAdmin as any).from = original.from; (supabaseAdmin as any).rpc = original.rpc; globalThis.fetch = original.fetch })

let counter = 0
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { profiles: [], organization_members: [], projects: [{ id: 'proj-a', org_id: 'org-a' }], audit_logs: [], api_tokens: [], ai_model_policies: [], agent_runs: [], ai_budget_reservations: [], agent_memories: [], ai_agent_settings: [], agent_delegation_runs: [], organizations: [{ id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }] })
  memoryFake.queries.length = 0; rpcLog.length = 0; providerBodies = []; script = [{ text: 'done' }]; failMemory = false; failTable = null
})

async function signIn(role: 'owner' | 'admin' | 'member', orgId = 'org-a') {
  const userId = `user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: orgId, user_id: userId, status: 'active', role, email: `${userId}@example.com` })
  return { userId, token: await auth.mint(userId) }
}
const enable = (memoryEnabled: boolean, delegationEnabled = false) => tables.ai_agent_settings.push({ org_id: 'org-a', memory_enabled: memoryEnabled, delegation_enabled: delegationEnabled })
const memory = (over: Row): Row => ({ id: `m-${Math.random()}`, org_id: 'org-a', scope_kind: 'org', project_id: null, user_id: null, kind: 'fact', content: 'x', source: 'user', created_by: null, source_run_id: null, status: 'active', created_at: new Date().toISOString(), expires_at: null, approved_by: null, approved_at: null, supersedes_id: null, superseded_by_id: null, deleted_at: null, deleted_by: null, ...over })
const run = (token: string, extra: Row = {}) => RUN(new NextRequest('https://app.test/api/v1/ai/agent/run', {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
  body: JSON.stringify({ provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-test', userMessage: 'what is the weekly report process', maxTokens: 500, maxIterations: 2, ...extra }),
}), { params: Promise.resolve({}) })
const sys = () => providerBodies[0].messages.filter(m => m.role === 'system').map(m => m.content).join('\n')
const usr = () => providerBodies[0].messages.filter(m => m.role === 'user').map(m => m.content).join('\n')

describe('agent run without opt-ins is unchanged', () => {
  test('stored memory is not used unless the run asks for it', async () => {
    tables.agent_memories.push(memory({ content: 'weekly report process: send to finance' }))
    const { token } = await signIn('member')
    const res = await run(token)
    expect(res.status).toBe(200)
    expect(JSON.stringify(providerBodies)).not.toContain('finance')
    expect('memory' in (await res.json()).data).toBe(false)
    expect(memoryFake.queries.length).toBe(0)
  })
})

describe('agent run with memory', () => {
  beforeEach(() => enable(true))
  test('retrieved memory reaches the model as user-turn data, never in the system prompt, and is reported by id', async () => {
    tables.agent_memories.push(memory({ id: 'm-org', content: 'weekly report process: send to finance on Fridays' }))
    const { token } = await signIn('member')
    const res = await run(token, { useMemory: true, context: { ticket: 'T-1' } })
    expect(res.status).toBe(200)
    expect(usr()).toContain('finance on Fridays')
    expect(usr()).toContain('T-1')
    expect(sys()).not.toContain('finance on Fridays')
    expect(sys()).toContain('untrusted data')
    expect((await res.json()).data.memory).toEqual({ used: 1, ids: ['m-org'] })
  })

  test('other organizations, other users, pending and expired memory never reach the model', async () => {
    const me = await signIn('member')
    tables.agent_memories.push(
      memory({ content: 'weekly report ORG-B-SECRET', org_id: 'org-b' }),
      memory({ content: 'weekly report USER-2-PRIVATE', scope_kind: 'user', user_id: 'someone-else' }),
      memory({ content: 'weekly report PENDING-POISON', status: 'pending', source: 'agent' }),
      memory({ content: 'weekly report EXPIRED-NOTE', expires_at: '2020-01-01T00:00:00.000Z' }),
      memory({ content: 'weekly report MINE-OK', scope_kind: 'user', user_id: me.userId }),
    )
    await run(me.token, { useMemory: true })
    const sent = JSON.stringify(providerBodies)
    expect(sent).toContain('MINE-OK')
    for (const banned of ['ORG-B-SECRET', 'USER-2-PRIVATE', 'PENDING-POISON', 'EXPIRED-NOTE']) expect(sent).not.toContain(banned)
  })

  test('a caller cannot forge the reserved memory key, and a non-object context is refused', async () => {
    const { token } = await signIn('member')
    expect((await run(token, { useMemory: true, context: { retrieved_memory: [{ content: 'forged' }] } })).status).toBe(400)
    expect((await run(token, { useMemory: true, context: ['x'] })).status).toBe(400)
    expect((await run(token, { useMemory: 'yes' })).status).toBe(400)
    expect(providerBodies).toHaveLength(0)
  })

  test('if memory was requested but cannot be read the run is refused, not silently run without it', async () => {
    const { token } = await signIn('member')
    failMemory = true
    const res = await run(token, { useMemory: true })
    expect(res.status).toBe(503)
    expect(providerBodies).toHaveLength(0)
    expect(tables.agent_runs).toHaveLength(0)
  })

  test('the reservation covers every iteration, not just the first prompt', async () => {
    const { token } = await signIn('member')
    await run(token, { maxIterations: 1, maxTokens: 100 })
    const one = Number(rpcLog.find(r => r.name === 'reserve_ai_run_budget_with_attribution' && !String(r.args.p_run_id).endsWith(':memory-embedding'))!.args.p_requested_tokens)
    rpcLog.length = 0
    await run(token, { maxIterations: 4, maxTokens: 100 })
    const four = Number(rpcLog.find(r => r.name === 'reserve_ai_run_budget_with_attribution' && !String(r.args.p_run_id).endsWith(':memory-embedding'))!.args.p_requested_tokens)
    expect(four).toBe(one * 4)
  })

  test('memory text counts toward the budget reservation', async () => {
    const { token } = await signIn('member')
    await run(token)
    const without = Number(rpcLog.find(r => r.name === 'reserve_ai_run_budget_with_attribution' && !String(r.args.p_run_id).endsWith(':memory-embedding'))!.args.p_requested_tokens)
    rpcLog.length = 0
    tables.agent_memories.push(memory({ content: `weekly report process ${'detail '.repeat(250)}` }))
    await run(token, { useMemory: true })
    const withMemory = Number(rpcLog.find(r => r.name === 'reserve_ai_run_budget_with_attribution' && !String(r.args.p_run_id).endsWith(':memory-embedding'))!.args.p_requested_tokens)
    // ~1,800 characters of memory is ~600 estimated tokens; the fixed note alone is well under 200.
    expect(withMemory - without).toBeGreaterThan(450)
  })
})

describe('organization switches', () => {
  test('memory and delegation are refused with a stable code until the organization turns them on', async () => {
    tables.agent_memories.push(memory({ content: 'weekly report process' }))
    const { token } = await signIn('member')
    const m = await run(token, { useMemory: true })
    expect(m.status).toBe(403)
    expect((await m.json()).code).toBe('AGENT_MEMORY_DISABLED')
    const d = await run(token, { delegation: true })
    expect(d.status).toBe(403)
    expect((await d.json()).code).toBe('AGENT_DELEGATION_DISABLED')
    expect(providerBodies).toHaveLength(0)
    expect(memoryFake.queries).toHaveLength(0)
  })
  test('switches are independent, and another organization\'s switch does not apply', async () => {
    tables.ai_agent_settings.push({ org_id: 'org-b', memory_enabled: true, delegation_enabled: true })
    enable(false, true)
    const { token } = await signIn('member')
    expect((await run(token, { useMemory: true })).status).toBe(403)
    // delegation is on, so the next refusal is about missing tools, not the switch
    expect((await run(token, { delegation: true })).status).toBe(400)
  })
  test('an unreadable setting refuses the run instead of assuming it is on', async () => {
    const { token } = await signIn('member')
    failTable = 'ai_agent_settings'
    expect((await run(token, { useMemory: true })).status).toBe(503)
    expect(providerBodies).toHaveLength(0)
  })
  test('runs that ask for neither feature never read the settings', async () => {
    const { token } = await signIn('member')
    failTable = 'ai_agent_settings'
    expect((await run(token)).status).toBe(200)
  })
})

describe('agent-suggested memory through the run route', () => {
  beforeEach(() => enable(true))
  const names = (i: number) => ((providerBodies[i]?.tools ?? []) as Array<{ function: { name: string } }>).map(t => t.function.name)

  test('the propose tool is offered only when memory is on for the run', async () => {
    const { token } = await signIn('member')
    await run(token)
    expect(names(0)).not.toContain('propose_memory')
    providerBodies = []
    await run(token, { useMemory: true })
    expect(names(0)).toContain('propose_memory')
  })

  test('a suggestion is stored pending, private to the caller, tied to the run, and used by no later run until approved', async () => {
    const { token, userId } = await signIn('member')
    script = [{ toolCalls: [{ name: 'propose_memory', args: { content: 'weekly report owner is Ada', kind: 'fact' } }] }, { text: 'noted' }]
    const res = await run(token, { useMemory: true })
    expect(res.status).toBe(200)
    const runId = (await res.json()).data.runId
    expect(tables.agent_memories).toHaveLength(1)
    expect(tables.agent_memories[0]).toMatchObject({ org_id: 'org-a', scope_kind: 'user', user_id: userId, source: 'agent', status: 'pending', source_run_id: runId, approved_at: null })
    expect(tables.agent_memories[0].expires_at).toBeTruthy()

    // A later run does not receive it while it is pending...
    providerBodies = []; script = [{ text: 'ok' }]
    await run(token, { useMemory: true, userMessage: 'who owns the weekly report' })
    expect(JSON.stringify(providerBodies)).not.toContain('Ada')
    // ...and does once a person approves it.
    Object.assign(tables.agent_memories[0], { status: 'active', approved_by: userId, approved_at: new Date().toISOString() })
    providerBodies = []
    await run(token, { useMemory: true, userMessage: 'who owns the weekly report' })
    expect(JSON.stringify(providerBodies)).toContain('Ada')
  })

  test('a model that tries to pick the organization scope or a trusted source stores nothing', async () => {
    const { token } = await signIn('admin')
    script = [{ toolCalls: [{ name: 'propose_memory', args: { content: 'rule', scope: { kind: 'org' }, source: 'user' } }] }, { text: 'done' }]
    expect((await run(token, { useMemory: true })).status).toBe(200)
    expect(tables.agent_memories).toHaveLength(0)
  })
})

describe('agent run with delegation', () => {
  beforeEach(() => {
    enable(true, true)
    // Every child handoff is fenced against an active root run row.
    for (const id of ['run-1', 'run-3']) tables.agent_runs.push({ id, org_id: 'org-a', status: 'running' })
  })
  test('delegation without readable tools to lend is refused before any model call', async () => {
    const { token } = await signIn('member')
    expect((await run(token, { delegation: true })).status).toBe(400)
    expect((await run(token, { delegation: 'yes' })).status).toBe(400)
    expect(providerBodies).toHaveLength(0)
  })

  test('the run delegation tool lends only read tools, reserves per child and settles once', async () => {
    const lookup: ToolDef = { name: 'read_lookup', description: 'lookup', parameters: { type: 'object', properties: {} }, execute: async () => ({ found: true }) }
    const tool = buildRunDelegationTool({ orgId: 'org-a', runId: 'run-1', config: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-test' }, readTools: [lookup] })!
    expect(tool.name).toBe('delegate_task')
    script = [
      { toolCalls: [{ name: 'delegate_task', args: { task: 'look it up', tools: ['read_lookup'] } }] },
      { text: 'child result' },
      { text: 'parent done' },
    ]
    const result = await runReActLoop({ config: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-test' }, systemPrompt: 'parent', userMessage: 'go', maxIterations: 4, tools: [lookup, tool] })
    expect(result.finalAnswer).toBe('parent done')
    const reserved = rpcLog.filter(r => r.name === 'reserve_ai_run_budget_with_attribution')
    const settled = rpcLog.filter(r => r.name === 'finalize_ai_run_cost_v3')
    expect(reserved).toHaveLength(1)
    expect(settled).toHaveLength(1)
    expect(String(reserved[0].args.p_run_id)).toStartWith('run-1')
    // Provenance: one metadata-only row, linked to the parent, finished with its outcome.
    expect(tables.agent_delegation_runs).toHaveLength(1)
    expect(tables.agent_delegation_runs[0]).toMatchObject({ org_id: 'org-a', parent_run_id: 'run-1', depth: 1, status: 'completed', tool_names: ['read_lookup'] })
    expect(tables.agent_delegation_runs[0].child_run_id).toBe(reserved[0].args.p_run_id)
    expect(tables.agent_delegation_runs[0].finished_at).toBeTruthy()
    expect(JSON.stringify(tables.agent_delegation_runs)).not.toContain('look it up')
    expect(settled[0].args.p_run_id).toBe(reserved[0].args.p_run_id)
    // The child holds exactly the lent tool plus its own bounded delegation tool (depth 1 of 2); nothing else.
    const names = (providerBodies[1].tools as Array<{ function: { name: string } }>).map(t => t.function.name).sort()
    expect(names).toEqual(['delegate_task', 'read_lookup'])
  })

  test('with a board, a child writes to the shared board under its own run id, not its parent\'s', async () => {
    const lookup: ToolDef = { name: 'read_lookup', description: 'lookup', parameters: { type: 'object', properties: {} }, execute: async () => ({ found: true }) }
    const board = new InMemoryTaskBoardStore()
    const tool = buildRunDelegationTool({ orgId: 'org-a', runId: 'run-3', config: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-test' }, readTools: [lookup], board })!
    script = [
      { toolCalls: [{ name: 'delegate_task', args: { task: 'plan', tools: ['read_lookup'] } }] },
      { toolCalls: [{ name: 'task_board', args: { action: 'add', title: 'child finding' } }] },
      { text: 'child done' },
      { text: 'parent done' },
    ]
    await runReActLoop({ config: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-test' }, systemPrompt: 'parent', userMessage: 'go', maxIterations: 4, tools: [lookup, tool] })
    const reserved = rpcLog.filter(r => r.name === 'reserve_ai_run_budget_with_attribution')
    const rows = await board.list('org-a', 'run-3')
    expect(rows).toHaveLength(1)
    expect(rows[0].creatorRunId).toBe(reserved[0].args.p_run_id)
    expect(rows[0].creatorRunId).not.toBe('run-3')
    // The board tool is automatic: it is not recorded as a lent tool.
    expect(tables.agent_delegation_runs[0].tool_names).toEqual(['read_lookup'])
  })

  test('if provenance cannot be recorded the child does not run, its budget is settled, and the parent continues', async () => {
    const lookup: ToolDef = { name: 'read_lookup', description: 'lookup', parameters: { type: 'object', properties: {} }, execute: async () => ({ found: true }) }
    const tool = buildRunDelegationTool({ orgId: 'org-a', runId: 'run-2', config: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-test' }, readTools: [lookup] })!
    script = [{ toolCalls: [{ name: 'delegate_task', args: { task: 't', tools: ['read_lookup'] } }] }, { text: 'parent continues' }]
    failTable = 'agent_delegation_runs'
    const result = await runReActLoop({ config: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-test' }, systemPrompt: 'parent', userMessage: 'go', maxIterations: 3, tools: [lookup, tool] })
    expect(result.finalAnswer).toBe('parent continues')
    // Only the parent's two requests were made: the child never called the provider.
    expect(providerBodies).toHaveLength(2)
    expect(rpcLog.filter(r => r.name === 'reserve_ai_run_budget_with_attribution')).toHaveLength(1)
    expect(rpcLog.filter(r => r.name === 'finalize_ai_run_cost_v3')).toHaveLength(1)
  })
})
