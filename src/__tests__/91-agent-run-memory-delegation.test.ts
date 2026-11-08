import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { runReActLoop, type ToolDef } from '@/services/ai-orchestrator'
import { buildRunDelegationTool } from '@/services/agent-run-extensions'
import { createFakeDb, startSessionAuth, type Row, type Tables } from './session-route-fixture'
import { createMemoryTableFake } from './memory-db-fake'

// Real agent-run route, real memory retrieval, real budget calls. Only the
// database (in memory) and the provider endpoint are replaced.

const tables: Tables = {}
const rpcLog: Array<{ name: string; args: Row }> = []
let failMemory = false
const fake = createFakeDb(tables, {
  rpc: (name, args) => {
    rpcLog.push({ name, args })
    if (name === 'reserve_ai_run_budget') tables.ai_budget_reservations.push({ org_id: args.p_org_id, run_id: args.p_run_id, reserved_tokens: args.p_requested_tokens, status: 'reserved', provider: 'openai', model: 'gpt-4o-mini', created_at: new Date().toISOString() })
    if (name === 'reserve_ai_run_budget') return { data: [{ allowed: true, daily_limit: 1_000_000, used_tokens: 10, remaining_tokens: 999_990 }], error: null }
    if (name === 'get_ai_pricing_profile') return { data: [], error: null }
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
    if (!String(input).startsWith('https://api.openai.com')) return original.fetch(input, init)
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
  Object.assign(tables, { profiles: [], organization_members: [], projects: [{ id: 'proj-a', org_id: 'org-a' }], audit_logs: [], api_tokens: [], ai_model_policies: [], agent_runs: [], ai_budget_reservations: [], agent_memories: [] })
  rpcLog.length = 0; providerBodies = []; script = [{ text: 'done' }]; failMemory = false
})

async function signIn(role: 'owner' | 'admin' | 'member', orgId = 'org-a') {
  const userId = `user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: orgId, user_id: userId, status: 'active', role, email: `${userId}@example.com` })
  return { userId, token: await auth.mint(userId) }
}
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

  test('memory text counts toward the budget reservation', async () => {
    const { token } = await signIn('member')
    await run(token)
    const without = Number(rpcLog.find(r => r.name === 'reserve_ai_run_budget')!.args.p_requested_tokens)
    rpcLog.length = 0
    tables.agent_memories.push(memory({ content: `weekly report process ${'detail '.repeat(250)}` }))
    await run(token, { useMemory: true })
    const withMemory = Number(rpcLog.find(r => r.name === 'reserve_ai_run_budget')!.args.p_requested_tokens)
    // ~1,800 characters of memory is ~600 estimated tokens; the fixed note alone is well under 200.
    expect(withMemory - without).toBeGreaterThan(450)
  })
})

describe('agent run with delegation', () => {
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
    const reserved = rpcLog.filter(r => r.name === 'reserve_ai_run_budget')
    const settled = rpcLog.filter(r => r.name === 'finalize_ai_run_cost_v3')
    expect(reserved).toHaveLength(1)
    expect(settled).toHaveLength(1)
    expect(String(reserved[0].args.p_run_id)).toStartWith('run-1')
    expect(settled[0].args.p_run_id).toBe(reserved[0].args.p_run_id)
    // The child holds exactly the lent tool plus its own bounded delegation tool (depth 1 of 2); nothing else.
    const names = (providerBodies[1].tools as Array<{ function: { name: string } }>).map(t => t.function.name).sort()
    expect(names).toEqual(['delegate_task', 'read_lookup'])
  })
})
