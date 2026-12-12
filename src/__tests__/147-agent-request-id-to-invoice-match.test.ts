import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { buildRunDelegationTool } from '@/services/agent-run-extensions'
import { finalizeAiRunBudget } from '@/services/ai-budget'
import type { DelegationOutcome } from '@/services/agent-delegation'
import type { ToolDef } from '@/services/ai-orchestrator'
import { createFakeDb, type Row, type Tables } from './session-route-fixture'
import { mockProviderDns } from './provider-test-dns'

mockProviderDns()

// The invoice match joins a provider invoice line's request id to ai_budget_reservations.provider_request_ids
// (supabase/tests/0063 proves that join in SQL). This proves the other half end to end: the ids a provider really
// returned to an agent run, and to its sub-agent, end up on the right reservation row, and a different run's row
// does not get them.

// The root run must be active: every child handoff and provider call is fenced against it.
const activeRoot = () => ({ id: 'run-1', org_id: 'org-a', status: 'running' })
const tables: Tables = { agent_delegation_runs: [], ai_budget_reservations: [], agent_runs: [activeRoot()] }
let rpcLog: Array<{ name: string; args: Row }> = []
const fake = createFakeDb(tables, {
  rpc: (name, args) => {
    rpcLog.push({ name, args })
    if (name === 'reserve_ai_run_budget_with_attribution') {
      tables.ai_budget_reservations.push({ org_id: args.p_org_id, run_id: args.p_run_id, provider: 'openai', model: 'gpt-4o-mini', reserved_tokens: 1000, created_at: new Date().toISOString(), provider_request_ids: [] })
      return { data: [{ allowed: true, daily_limit: 1_000_000, used_tokens: 10, remaining_tokens: 999_990 }], error: null }
    }
    if (name === 'get_ai_month_usage') return { data: 0, error: null }
    if (name === 'get_ai_pricing_profile') return { data: [], error: null }
    if (name === 'record_ai_run_pending_settlement' || name === 'finalize_ai_run_cost_v3') return { data: true, error: null }
    return undefined
  },
})
const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc, fetch: globalThis.fetch }

beforeAll(() => {
  ;(supabaseAdmin as any).from = fake.from
  ;(supabaseAdmin as any).rpc = fake.rpc
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).includes('chat/completions')) return original.fetch(input as never)
    return new Response(JSON.stringify({
      id: 'chatcmpl_child_9', choices: [{ message: { content: 'done' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
    }), { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'req_child_9' } })
  }) as typeof fetch
})
afterAll(() => { (supabaseAdmin as any).from = original.from; (supabaseAdmin as any).rpc = original.rpc; globalThis.fetch = original.fetch })
beforeEach(() => { rpcLog = []; tables.organizations = [{ id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }]; tables.agent_delegation_runs.splice(0); tables.ai_budget_reservations.splice(0); tables.agent_runs.splice(0, tables.agent_runs.length, activeRoot()) })

const lent: ToolDef = { name: 'read_things', description: '', parameters: { type: 'object', properties: {} }, execute: async () => ({ ok: true }) }
const config = { provider: 'openai' as const, model: 'gpt-4o-mini', apiKey: 'k' }
const row = (runId: string) => tables.ai_budget_reservations.find(r => r.run_id === runId)

describe('provider request ids reach the reservation an invoice is matched against', () => {
  test('a sub-agent\'s provider request ids are stored on its own reservation, not the parent\'s', async () => {
    tables.ai_budget_reservations.push({ org_id: 'org-a', run_id: 'run-1', provider: 'openai', model: 'gpt-4o-mini', reserved_tokens: 1000, created_at: new Date().toISOString(), provider_request_ids: [] })
    const tool = buildRunDelegationTool({ orgId: 'org-a', runId: 'run-1', config, readTools: [lent] })!
    const outcome = await tool.execute({ task: 'look it up', tools: ['read_things'] }) as DelegationOutcome
    expect(outcome.status).toBe('completed')
    const childRunId = rpcLog.find(call => call.name === 'reserve_ai_run_budget_with_attribution')!.args.p_run_id as string
    expect(childRunId).not.toBe('run-1')
    expect(row(childRunId)!.provider_request_ids).toEqual(expect.arrayContaining(['chatcmpl_child_9', 'req_child_9']))
    expect(row('run-1')!.provider_request_ids).toEqual([])
  })

  test('a main run\'s ids are stored on its reservation, de-duplicated and cleaned', async () => {
    tables.ai_budget_reservations.push({ org_id: 'org-a', run_id: 'run-2', provider: 'openai', model: 'gpt-4o-mini', reserved_tokens: 1000, created_at: new Date().toISOString(), provider_request_ids: [] })
    tables.ai_budget_reservations.push({ org_id: 'org-a', run_id: 'run-3', provider: 'openai', model: 'gpt-4o-mini', reserved_tokens: 1000, created_at: new Date().toISOString(), provider_request_ids: [] })
    await finalizeAiRunBudget('org-a', 'run-2', 60, 'completed', {
      promptTokens: 50, completionTokens: 10, totalTokens: 60, usageReported: true,
      providerRequestIds: ['req_main_1', 'req_main_1', 'bad\nid', ''], allowServerPricingScopeFallback: false,
    } as never)
    expect(row('run-2')!.provider_request_ids).toEqual(['req_main_1'])
    expect(row('run-3')!.provider_request_ids).toEqual([])
  })
})
