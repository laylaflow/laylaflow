import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { buildRunDelegationTool } from '@/services/agent-run-extensions'
import { createDelegationTool, type DelegationOutcome } from '@/services/agent-delegation'
import type { ToolDef } from '@/services/ai-orchestrator'
import { createFakeDb, type Row, type Tables } from './session-route-fixture'
import { mockProviderDns } from './provider-test-dns'

mockProviderDns()

// A sub-agent's budget is settled with the same usage evidence a main run records (provider request ids, token
// kinds, whether usage was reported), so its spending can be matched against the provider's invoice.

// The root run must be active: every child handoff and provider call is fenced against it.
const activeRoot = () => ({ id: 'run-1', org_id: 'org-a', status: 'running' })
const tables: Tables = { agent_delegation_runs: [], agent_runs: [activeRoot()] }
let rpcLog: Array<{ name: string; args: Row }> = []
const fake = createFakeDb(tables, {
  rpc: (name, args) => {
    rpcLog.push({ name, args })
    if (name === 'reserve_ai_run_budget_with_attribution') return { data: [{ allowed: true, daily_limit: 1_000_000, used_tokens: 10, remaining_tokens: 999_990 }], error: null }
    if (name === 'get_ai_month_usage') return { data: 0, error: null }
    if (name === 'get_ai_pricing_profile') return { data: [], error: null }
    if (name === 'record_ai_run_pending_settlement' || name === 'finalize_ai_run_cost_v3') return { data: true, error: null }
    return undefined
  },
})
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc, fetch: globalThis.fetch }
let providerStatus = 200
let secondCallFails = false
let providerCalls = 0

beforeAll(() => {
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).includes('chat/completions')) return original.fetch(input as never)
    providerCalls++
    if (secondCallFails) {
      if (providerCalls >= 2) return new Response('{"error":"boom"}', { status: 500 })
      return new Response(JSON.stringify({
        id: 'chatcmpl_part_1', choices: [{ message: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_things', arguments: '{}' } }] }, finish_reason: 'tool_calls' }],
        usage: { prompt_tokens: 40, completion_tokens: 5, total_tokens: 45 },
      }), { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'req_part_1' } })
    }
    if (providerStatus !== 200) return new Response('{"error":"boom"}', { status: providerStatus })
    return new Response(JSON.stringify({
      id: 'chatcmpl_child_1', choices: [{ message: { content: 'child answer' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 30 } },
    }), { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'req_child_abc' } })
  }) as typeof fetch
})
afterAll(() => { (supabaseAdmin as any).from = original.from; (supabaseAdmin as any).rpc = original.rpc; globalThis.fetch = original.fetch })
beforeEach(() => { rpcLog = []; tables.organizations = [{ id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }]; providerStatus = 200; secondCallFails = false; providerCalls = 0; tables.agent_delegation_runs.splice(0); tables.agent_runs.splice(0, tables.agent_runs.length, activeRoot()) })

const lent: ToolDef = { name: 'read_things', description: '', parameters: { type: 'object', properties: {} }, execute: async () => ({ ok: true }) }
const config = { provider: 'openai' as const, model: 'gpt-4o-mini', apiKey: 'k' }
const delegate = async () => {
  const tool = buildRunDelegationTool({ orgId: 'org-a', runId: 'run-1', config, readTools: [lent] })!
  return await tool.execute({ task: 'look it up', tools: ['read_things'] }) as DelegationOutcome
}
const settlements = () => rpcLog.filter(call => call.name === 'record_ai_run_pending_settlement')

describe('delegation capacity is returned when a child never starts', () => {
  test('a failed budget reservation also returns the reserved fan-out capacity', async () => {
    let reservations = 0
    let starts = 0
    const tool = createDelegationTool({
      parentRunId: 'root',
      depth: 0,
      config,
      grantableTools: [lent],
      limits: { maxChildrenPerAgent: 1, maxTotalDescendants: 1 },
      reserveBudget: async () => {
        reservations++
        if (reservations === 1) throw new Error('ledger unavailable')
        return true
      },
      settleBudget: async () => {},
      onChildStarted: async () => { starts++ },
      onChildFinished: async () => true,
      runChild: async () => ({
        finalAnswer: 'completed after recovery',
        iterations: [],
        toolCalls: [],
        totalTokens: { promptTokens: 1, completionTokens: 1, totalTokens: 2, usageReported: true, providerRequestIds: [] },
      }) as never,
    })!
    const unavailable = await tool.execute({ task: 'first attempt' }) as DelegationOutcome
    const recovered = await tool.execute({ task: 'second attempt' }) as DelegationOutcome
    expect(unavailable).toMatchObject({ status: 'refused', code: 'AI_BUDGET_UNAVAILABLE' })
    expect(recovered.status).toBe('completed')
    expect(reservations).toBe(2)
    expect(starts).toBe(1)
  })
  test('a failed durable child-start record returns fan-out capacity but still settles its reservation', async () => {
    let starts = 0
    let reservations = 0
    let settlements = 0
    let childRuns = 0
    const tool = createDelegationTool({
      parentRunId: 'root',
      depth: 0,
      config,
      grantableTools: [lent],
      limits: { maxChildrenPerAgent: 1, maxTotalDescendants: 1 },
      reserveBudget: async () => { reservations++; return true },
      settleBudget: async () => { settlements++ },
      onChildStarted: async () => {
        starts++
        if (starts === 1) throw new Error('provenance storage unavailable')
      },
      onChildFinished: async () => true,
      runChild: async () => {
        childRuns++
        return {
          finalAnswer: 'completed after provenance recovery',
          iterations: [],
          toolCalls: [],
          totalTokens: { promptTokens: 1, completionTokens: 1, totalTokens: 2, usageReported: true, providerRequestIds: [] },
        } as never
      },
    })!
    const unavailable = await tool.execute({ task: 'first attempt' }) as DelegationOutcome
    const recovered = await tool.execute({ task: 'second attempt' }) as DelegationOutcome
    expect(unavailable.status).toBe('failed')
    expect(recovered.status).toBe('completed')
    expect({ reservations, settlements, starts, childRuns }).toEqual({ reservations: 2, settlements: 2, starts: 2, childRuns: 1 })
  })
  test('a denied budget reservation does not consume per-agent or tree fan-out capacity', async () => {
    let reservations = 0
    let starts = 0
    const tool = createDelegationTool({
      parentRunId: 'root',
      depth: 0,
      config,
      grantableTools: [lent],
      limits: { maxChildrenPerAgent: 1, maxTotalDescendants: 1 },
      reserveBudget: async () => ++reservations > 1,
      settleBudget: async () => {},
      onChildStarted: async () => { starts++ },
      onChildFinished: async () => true,
      runChild: async () => ({
        finalAnswer: 'completed after retry',
        iterations: [],
        toolCalls: [],
        totalTokens: { promptTokens: 1, completionTokens: 1, totalTokens: 2, usageReported: true, providerRequestIds: [] },
      }) as never,
    })!
    const denied = await tool.execute({ task: 'first attempt' }) as DelegationOutcome
    const retried = await tool.execute({ task: 'second attempt' }) as DelegationOutcome
    expect(denied).toMatchObject({ status: 'refused', code: 'AI_DAILY_BUDGET_EXCEEDED' })
    expect(retried.status).toBe('completed')
    expect(reservations).toBe(2)
    expect(starts).toBe(1)
  })
})

describe('the run extension forwards the root deadline into delegation', () => {
  test('an expired root deadline prevents a child reservation before provenance or provider work', async () => {
    const tool = buildRunDelegationTool({
      orgId: 'org-a', runId: 'run-expired', config, readTools: [lent],
      deadlineAt: Date.now() - 1,
    })!
    const outcome = await tool.execute({ task: 'must not start' }) as DelegationOutcome
    expect(outcome).toMatchObject({ status: 'refused', code: 'AGENT_DEADLINE' })
    expect(rpcLog).toEqual([])
    expect(tables.agent_delegation_runs).toEqual([])
  })
})

describe('delegated children inherit the root run deadline', () => {
  test('a child deadline is the earlier of its own timeout and the root deadline', async () => {
    const rootDeadlineAt = Date.now() + 60_000
    let childDeadlineAt = 0
    const tool = createDelegationTool({
      parentRunId: 'root', depth: 0, config, grantableTools: [lent],
      deadlineAt: rootDeadlineAt,
      limits: { childTimeoutMs: 120_000 },
      reserveBudget: async () => true,
      settleBudget: async () => {},
      runChild: async params => {
        childDeadlineAt = params.deadlineAt ?? 0
        return {
          finalAnswer: 'child complete', iterations: [], toolCalls: [],
          totalTokens: { promptTokens: 1, completionTokens: 1, totalTokens: 2, usageReported: true, providerRequestIds: [] },
        } as never
      },
    })!
    const outcome = await tool.execute({ task: 'child task' }) as DelegationOutcome
    expect(outcome.status).toBe('completed')
    expect(childDeadlineAt).toBe(rootDeadlineAt)
  })

  test('a nested child inherits the same root deadline instead of resetting its own window', async () => {
    const rootDeadlineAt = Date.now() + 60_000
    const seenDeadlines: number[] = []
    const tool = createDelegationTool({
      parentRunId: 'root', depth: 0, config, grantableTools: [lent],
      deadlineAt: rootDeadlineAt,
      limits: { childTimeoutMs: 120_000 },
      reserveBudget: async () => true,
      settleBudget: async () => {},
      runChild: async params => {
        seenDeadlines.push(params.deadlineAt ?? 0)
        const nested = params.tools?.find(candidate => candidate.name === 'delegate_task')
        if (nested) {
          const nestedOutcome = await nested.execute({ task: 'grandchild task' }) as DelegationOutcome
          expect(nestedOutcome.status).toBe('completed')
        }
        return {
          finalAnswer: 'child complete', iterations: [], toolCalls: [],
          totalTokens: { promptTokens: 1, completionTokens: 1, totalTokens: 2, usageReported: true, providerRequestIds: [] },
        } as never
      },
    })!
    const outcome = await tool.execute({ task: 'child task' }) as DelegationOutcome
    expect(outcome.status).toBe('completed')
    expect(seenDeadlines).toEqual([rootDeadlineAt, rootDeadlineAt])
  })

  test('delegation refuses to reserve budget after the root deadline has expired', async () => {
    let reservations = 0
    const tool = createDelegationTool({
      parentRunId: 'root', depth: 0, config, grantableTools: [lent],
      deadlineAt: Date.now() - 1,
      reserveBudget: async () => { reservations++; return true },
      settleBudget: async () => {},
    })!
    const outcome = await tool.execute({ task: 'too late' }) as DelegationOutcome
    expect(outcome).toMatchObject({ status: 'refused', code: 'AGENT_DEADLINE' })
    expect(reservations).toBe(0)
  })
})

describe('sub-agent settlement carries usage evidence', () => {
  test('a finished sub-agent settles with its provider request ids, token kinds and usage flag', async () => {
    const outcome = await delegate()
    expect(outcome.status).toBe('completed')
    expect(settlements()).toHaveLength(1)
    const call = settlements()[0].args
    expect(call.p_status).toBe('completed')
    expect(call.p_actual_tokens).toBe(120)
    expect(call.p_usage).toMatchObject({ inputTokens: 100, outputTokens: 20, usageReported: true })
    // Like the main agent run, never price a tenant's own key with the server's default pricing region or tier.
    expect(call.p_usage.allowServerPricingScopeFallback).toBe(false)
    expect(call.p_usage.providerRequestIds).toEqual(expect.arrayContaining(['chatcmpl_child_1', 'req_child_abc']))
  })
  test('the evidence is for the child\'s own reservation, not the parent\'s', async () => {
    await delegate()
    const reserved = rpcLog.find(call => call.name === 'reserve_ai_run_budget_with_attribution')!.args.p_run_id
    expect(settlements()[0].args.p_run_id).toBe(reserved)
    expect(reserved).not.toBe('run-1')
  })
  test('a sub-agent whose provider call fails settles as failed with no invented usage', async () => {
    providerStatus = 500
    const outcome = await delegate()
    expect(outcome.status).toBe('failed')
    expect(settlements()).toHaveLength(1)
    expect(settlements()[0].args.p_status).toBe('failed')
    expect(settlements()[0].args.p_usage.providerRequestIds ?? []).toEqual([])
  })
})

describe('a sub-agent that fails part-way still reports the requests that reached the provider', () => {
  test('its first request\'s ids are settled with the failure, and tokens are not invented', async () => {
    secondCallFails = true
    const outcome = await delegate()
    expect(outcome.status).toBe('failed')
    expect(settlements()).toHaveLength(1)
    const call = settlements()[0].args
    expect(call.p_status).toBe('failed')
    expect(call.p_usage.providerRequestIds).toEqual(expect.arrayContaining(['chatcmpl_part_1', 'req_part_1']))
    // The failed run keeps its reservation: no token count of the partial run is claimed.
    expect(call.p_actual_tokens).toBe(0)
  })
  test('the delegation tool passes what the loop exposed, only when it holds request ids', async () => {
    const seen: Array<unknown> = []
    const make = (child: (params: { usageSink?: (u: unknown) => void }) => Promise<unknown>) => createDelegationTool({
      parentRunId: 'r', depth: 0, config, grantableTools: [lent], reserveBudget: async () => true,
      settleBudget: async (_id, tokens, status, usage) => { seen.push({ tokens, status, usage }) },
      runChild: child as never,
    })!
    const live = { providerRequestIds: ['req_live'], totalTokens: 9 }
    await make(async params => { params.usageSink?.(live); throw new Error('boom') }).execute({ task: 't', tools: ['read_things'] })
    await make(async params => { params.usageSink?.({ providerRequestIds: [] }); throw new Error('boom') }).execute({ task: 't', tools: ['read_things'] })
    expect(seen[0]).toEqual({ tokens: 0, status: 'failed', usage: live })
    expect((seen[1] as { usage?: unknown }).usage).toBeUndefined()
  })
})

describe('the delegation tool hands usage over only when the child finished', () => {
  test('success passes the usage object; failure passes none', async () => {
    const seen: Array<unknown> = []
    const make = (child: () => Promise<unknown>) => createDelegationTool({
      parentRunId: 'r', depth: 0, config, grantableTools: [lent], reserveBudget: async () => true,
      settleBudget: async (_id, _tokens, _status, usage) => { seen.push(usage) },
      runChild: child as never,
    })!
    const usage = { promptTokens: 1, completionTokens: 2, totalTokens: 3, providerRequestIds: ['x'] }
    await make(async () => ({ finalAnswer: 'ok', iterations: [], toolCalls: [], totalTokens: usage })).execute({ task: 't', tools: ['read_things'] })
    await make(async () => { throw new Error('boom') }).execute({ task: 't', tools: ['read_things'] })
    expect(seen[0]).toEqual(usage)
    expect(seen[1]).toBeUndefined()
  })
})
