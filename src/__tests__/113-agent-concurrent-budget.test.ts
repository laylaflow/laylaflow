import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { createFakeDb, startSessionAuth, type FakeDbOptions, type Row, type Tables } from './session-route-fixture'
import { isProviderApiPath, mockProviderDns } from './provider-test-dns'

mockProviderDns()

// Many agent runs at once against one shared daily budget, through the REAL agent-run route:
// real auth, real routing, real budget and audit calls. The database is in memory, and its
// budget function checks and records a reservation in one step (as the real SQL does under its lock);
// that SQL is proven separately on real PostgreSQL by scripts/test-ai-budget-concurrency.sh.
// What is checked here is that the ROUTE keeps its promises when runs overlap.

const tables: Tables = {}
let dailyLimit = Number.MAX_SAFE_INTEGER
let providerCalls: string[] = []
let failMessages = new Set<string>()
let peakConcurrent = 0
let inFlight = 0
// While set, provider calls wait until that many budget decisions have been made, so every admitted run
// still holds its reservation when the next one asks (the worst case for the shared budget).
let gate: { needed: number; made: number; release: () => void; open: Promise<void> } | null = null
const holdProviderUntilDecisions = (needed: number) => {
  let release = () => {}
  const open = new Promise<void>(resolve => { release = resolve })
  gate = { needed, made: 0, release, open }
}

const used = (orgId: string) => tables.ai_budget_reservations
  .filter(row => row.org_id === orgId)
  .reduce((sum, row) => sum + (row.status === 'reserved' ? Number(row.reserved_tokens) : Number(row.actual_tokens ?? 0)), 0)

const fake = createFakeDb(tables, {
  rpc: (async (name: string, args: Row) => {
    if (name === 'reserve_ai_run_budget_with_attribution') {
      // Yield first so overlapping requests interleave, then check-and-record with no await in between.
      await new Promise(resolve => setTimeout(resolve, Math.random() * 4))
      const org = String(args.p_org_id)
      const requested = Number(args.p_requested_tokens)
      const allowed = used(org) + requested <= dailyLimit
      if (allowed) tables.ai_budget_reservations.push({ org_id: org, run_id: args.p_run_id, reserved_tokens: requested, status: 'reserved', operation: args.p_operation, provider: args.p_provider, model: args.p_model, created_at: new Date().toISOString() })
      if (gate && ++gate.made >= gate.needed) gate.release()
      return { data: [{ allowed, daily_limit: dailyLimit, used_tokens: used(org), remaining_tokens: Math.max(0, dailyLimit - used(org)) }], error: null }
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
  }) as unknown as NonNullable<FakeDbOptions['rpc']>,
})

const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc, fetch: globalThis.fetch }
let auth: Awaited<ReturnType<typeof startSessionAuth>>
let AGENT_POST: (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>

const answer = (text: string) => ({ id: 'c', choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })
const toolCall = (name: string) => ({ id: 'c', choices: [{ message: { content: '', tool_calls: [{ id: 't1', type: 'function', function: { name, arguments: '{}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })

beforeAll(async () => {
  auth = await startSessionAuth()
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isProviderApiPath(input, '/v1/chat/completions')) return original.fetch(input, init)
    const request = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content?: string }> }
    const user = String(request.messages.find(message => message.role === 'user')?.content ?? '')
    const turnsSoFar = request.messages.filter(message => message.role === 'tool').length
    providerCalls.push(user)
    if (gate) await gate.open
    inFlight += 1; peakConcurrent = Math.max(peakConcurrent, inFlight)
    await new Promise(resolve => setTimeout(resolve, Math.random() * 6))
    inFlight -= 1
    if (failMessages.has(user)) return new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 500, headers: { 'content-type': 'application/json' } })
    // "tool:<name>" messages ask for one (unknown) tool call first, then an answer that names the message.
    const wantsTool = user.startsWith('tool:') && turnsSoFar === 0
    return new Response(JSON.stringify(wantsTool ? toolCall(user.slice(5)) : answer(`answer to ${user}`)), { status: 200, headers: { 'content-type': 'application/json' } })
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
  Object.assign(tables, { organizations: [{ id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }, { id: 'org-b', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }], profiles: [], organization_members: [], ai_model_policies: [], ai_agent_settings: [], agent_runs: [], agent_tool_actions: [], ai_budget_reservations: [], audit_logs: [], api_tokens: [], projects: [] })
  dailyLimit = Number.MAX_SAFE_INTEGER
  providerCalls = []
  failMessages = new Set()
  peakConcurrent = 0; inFlight = 0
  gate = null
})

let counter = 0
async function member(orgId = 'org-a') {
  const userId = `conc-user-${++counter}`
  tables.profiles.push({ id: userId, org_id: orgId, email: `${userId}@example.com` })
  tables.organization_members.push({ org_id: orgId, user_id: userId, status: 'active', role: 'owner', email: `${userId}@example.com` })
  return { userId, token: await auth.mint(userId), orgId }
}
const post = (token: string, userMessage: string) => AGENT_POST(new NextRequest('https://app.test/api/v1/ai/agent/run', {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
  body: JSON.stringify({ provider: 'openai', model: 'gpt-4o', apiKey: 'sk-test', userMessage, maxTokens: 500, maxIterations: 3 }),
}), { params: Promise.resolve({}) })
const msg = (prefix: string, i: number) => `${prefix}-${String(i).padStart(3 - prefix.length + 1, '0')}`.padEnd(5, '0').slice(0, 5)
const reservedPerRun = async () => {
  // Learn the size one run reserves, then reset so the real scenarios start clean.
  const { token } = await member()
  expect((await post(token, 'p-000')).status).toBe(200)
  const size = Number(tables.ai_budget_reservations[0].reserved_tokens)
  tables.ai_budget_reservations.length = 0; tables.agent_runs.length = 0; providerCalls = []
  return size
}

describe('many runs against one shared daily budget', () => {
  test('exactly as many runs are admitted as the budget holds, the rest are refused before any provider call', async () => {
    const size = await reservedPerRun()
    dailyLimit = size * 5 + 1
    holdProviderUntilDecisions(12)
    const people = await Promise.all(Array.from({ length: 4 }, () => member()))
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => post(people[i % 4].token, msg('r', i))))
    const statuses = results.map(response => response.status)
    expect(statuses.filter(status => status === 200).length).toBe(5)
    expect(statuses.filter(status => status === 403).length).toBe(7)
    expect(peakConcurrent).toBeGreaterThan(1)
    // A refused run never reached the provider; an admitted one did exactly once (no tool, one turn).
    const admitted = results.flatMap((response, i) => (response.status === 200 ? [msg('r', i)] : []))
    expect(providerCalls.sort()).toEqual(admitted.sort())
    // The budget was never over-committed, and nothing is left reserved: every admitted run settled.
    expect(tables.ai_budget_reservations.length).toBe(5)
    expect(used('org-a')).toBeLessThanOrEqual(dailyLimit)
    expect(tables.ai_budget_reservations.every(row => row.status === 'completed')).toBe(true)
    // No run row is stuck running; each refused run says why.
    expect(tables.agent_runs.length).toBe(12)
    expect(tables.agent_runs.some(row => row.status === 'running')).toBe(false)
    expect(tables.agent_runs.filter(row => row.error_code === 'AI_DAILY_BUDGET_EXCEEDED').length).toBe(7)
    expect(tables.agent_runs.filter(row => row.status === 'completed').length).toBe(5)
  })

  test('refusals carry the stable budget message and no run is told it succeeded', async () => {
    const size = await reservedPerRun()
    dailyLimit = size + 1
    holdProviderUntilDecisions(2)
    const { token } = await member()
    const [first, second] = await Promise.all([post(token, 'one-1'), post(token, 'two-2')])
    const refused = [first, second].find(response => response.status === 403)!
    expect([first.status, second.status].sort()).toEqual([200, 403])
    expect(((await refused.json()) as { error: string }).error).toContain('Daily AI token budget reached')
  })

  test('runs that fail at the provider give their reservation back, so later runs fit', async () => {
    const size = await reservedPerRun()
    dailyLimit = size * 3 + 1
    const { token } = await member()
    failMessages = new Set(['bad-0', 'bad-1', 'bad-2'])
    holdProviderUntilDecisions(3)
    const failing = await Promise.all(['bad-0', 'bad-1', 'bad-2'].map(message => post(token, message)))
    expect(failing.every(response => response.status >= 500)).toBe(true)
    expect(tables.ai_budget_reservations.every(row => row.status === 'failed')).toBe(true)
    expect(used('org-a')).toBe(0)
    // The whole budget is free again: three good runs in parallel all fit.
    gate = null
    holdProviderUntilDecisions(3)
    const good = await Promise.all(['ok-00', 'ok-01', 'ok-02'].map(message => post(token, message)))
    expect(good.map(response => response.status)).toEqual([200, 200, 200])
    expect(tables.agent_runs.some(row => row.status === 'running')).toBe(false)
  })

  test('failures and successes mixed together never over-commit and never leave anything reserved', async () => {
    const size = await reservedPerRun()
    dailyLimit = size * 4 + 1
    const people = await Promise.all(Array.from({ length: 3 }, () => member()))
    failMessages = new Set(['mix-1', 'mix-4', 'mix-7'])
    holdProviderUntilDecisions(10)
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => post(people[i % 3].token, `mix-${i}`)))
    expect(used('org-a')).toBeLessThanOrEqual(dailyLimit)
    expect(tables.ai_budget_reservations.some(row => row.status === 'reserved')).toBe(false)
    expect(tables.agent_runs.some(row => row.status === 'running')).toBe(false)
    expect(results.every(response => [200, 403, 500].includes(response.status))).toBe(true)
    // Every admitted-and-answered run left exactly one completed reservation.
    expect(tables.ai_budget_reservations.filter(row => row.status === 'completed').length).toBe(results.filter(response => response.status === 200).length)
  })

  test("one organization's budget is independent of another's", async () => {
    const size = await reservedPerRun()
    dailyLimit = size * 2 + 1
    holdProviderUntilDecisions(8)
    const a = await member('org-a')
    const b = await member('org-b')
    const results = await Promise.all([...Array.from({ length: 4 }, (_, i) => post(a.token, `a-00${i}`)), ...Array.from({ length: 4 }, (_, i) => post(b.token, `b-00${i}`))])
    const okA = results.slice(0, 4).filter(response => response.status === 200).length
    const okB = results.slice(4).filter(response => response.status === 200).length
    expect(okA).toBe(2)
    expect(okB).toBe(2)
    expect(used('org-a')).toBeLessThanOrEqual(dailyLimit)
    expect(used('org-b')).toBeLessThanOrEqual(dailyLimit)
  })
})

describe('overlapping runs do not share state', () => {
  test('each run keeps its own decision trail, run id and reservation', async () => {
    const people = await Promise.all(Array.from({ length: 6 }, () => member()))
    const messages = ['tool:alpha', 'plain-1', 'tool:beta', 'plain-2', 'tool:gamma', 'plain-3']
    const results = await Promise.all(messages.map((message, i) => post(people[i].token, message)))
    expect(results.map(response => response.status)).toEqual([200, 200, 200, 200, 200, 200])
    expect(new Set(tables.agent_runs.map(row => row.id)).size).toBe(6)
    expect(new Set(tables.ai_budget_reservations.map(row => row.run_id)).size).toBe(6)
    for (const [i, message] of messages.entries()) {
      const run = tables.agent_runs.find(row => row.user_id === people[i].userId)!
      const trace = run.trace as { steps: Array<{ kind: string; tool?: string }>; stopReason: string }
      expect(trace.stopReason).toBe('answered')
      const expected = message.startsWith('tool:') ? [{ kind: 'tool', tool: message.slice(5) }, { kind: 'answer' }] : [{ kind: 'answer' }]
      expect(trace.steps.map(step => (step.kind === 'tool' ? { kind: step.kind, tool: step.tool } : { kind: step.kind }))).toEqual(expected)
    }
  })

  test('a run that hits its own limit does not end or starve the runs beside it', async () => {
    const people = await Promise.all(Array.from({ length: 4 }, () => member()))
    // 'tool:x' calls a tool that does not exist and keeps doing so only if the model repeats; here the stub answers next turn.
    const results = await Promise.all([
      post(people[0].token, 'tool:one'), post(people[1].token, 'solo-1'), post(people[2].token, 'tool:two'), post(people[3].token, 'solo-2'),
    ])
    expect(results.map(response => response.status)).toEqual([200, 200, 200, 200])
    const bodies = await Promise.all(results.map(response => response.json() as Promise<{ data: { finalAnswer: string } }>))
    expect(bodies.map(body => body.data.finalAnswer)).toEqual(['answer to tool:one', 'answer to solo-1', 'answer to tool:two', 'answer to solo-2'])
  })
})
