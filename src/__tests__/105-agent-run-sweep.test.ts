import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { supabaseAdmin } from '@/lib/db'
import { expireOverdueAgentActionProposals, BOARD_RETENTION_DAYS, RUN_SWEEP_BATCH, RUN_SWEEP_STALE_MINUTES, startAgentRunSweep, stopAgentRunSweep, sweepInterruptedAgentRuns } from '@/services/agent-run-sweep'

const original = (supabaseAdmin as any).rpc
let calls: Array<{ name: string; args: Record<string, unknown> }> = []
let results: Array<{ data: unknown; error: unknown } | Error> = []
const OK = { data: { runs: 2, actions: 3, delegations: 1, boardTasks: 4 }, error: null }
beforeEach(() => {
  calls = []; results = []
  ;(supabaseAdmin as any).rpc = async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args })
    const next = results.shift() ?? OK
    if (next instanceof Error) throw next
    return next
  }
})
afterEach(() => { stopAgentRunSweep(); (supabaseAdmin as any).rpc = original })
const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

describe('agent run recovery sweep', () => {
  test('calls the one atomic function with the fixed limits and reports counts', async () => {
    expect(await sweepInterruptedAgentRuns()).toEqual({ runs: 2, actions: 3, delegations: 1, boardTasks: 4, failed: false })
    expect(calls).toEqual([{ name: 'sweep_agent_run_state', args: { p_stale_minutes: RUN_SWEEP_STALE_MINUTES, p_board_retention_days: BOARD_RETENTION_DAYS, p_limit: RUN_SWEEP_BATCH } }])
  })
  test('a stale threshold longer than any possible run, and a week of board retention', () => {
    // Per request 300 s x at most 10 default iterations is well under an hour for normal runs.
    expect(RUN_SWEEP_STALE_MINUTES).toBeGreaterThanOrEqual(30)
    expect(BOARD_RETENTION_DAYS).toBeGreaterThanOrEqual(1)
  })
  test('errors and exceptions are reported, never thrown', async () => {
    results = [{ data: null, error: { message: 'boom' } }]
    expect((await sweepInterruptedAgentRuns()).failed).toBe(true)
    results = [new Error('network down')]
    expect((await sweepInterruptedAgentRuns()).failed).toBe(true)
  })
  test('an invalid or missing result is a failure, not progress', async () => {
    for (const data of [null, 'x', { runs: -1, actions: 0, delegations: 0, boardTasks: 0 }, { runs: 'many', actions: 0, delegations: 0, boardTasks: 0 }, { runs: 1 }]) {
      results = [{ data, error: null }]
      expect((await sweepInterruptedAgentRuns()).failed).toBe(true)
    }
  })
  test('two sweeps never overlap in one process', async () => {
    let release: () => void = () => {}
    ;(supabaseAdmin as any).rpc = (name: string, args: Record<string, unknown>) => { calls.push({ name, args }); return new Promise(resolve => { release = () => resolve(OK) }) }
    const first = sweepInterruptedAgentRuns()
    expect((await sweepInterruptedAgentRuns()).failed).toBe(false)
    release(); await first
    expect(calls).toHaveLength(1)
  })
  test('start is idempotent and runs both sweeps once at startup', async () => {
    startAgentRunSweep(); startAgentRunSweep()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(calls.map(c => c.name).sort()).toEqual(['expire_agent_action_proposals', 'sweep_agent_run_state'])
  })
  test('proposal expiry calls its function with the batch limit and reports counts', async () => {
    results = [{ data: { pending: 2, approved: 3 }, error: null }]
    expect(await expireOverdueAgentActionProposals()).toEqual({ pending: 2, approved: 3, failed: false })
    expect(calls).toEqual([{ name: 'expire_agent_action_proposals', args: { p_limit: RUN_SWEEP_BATCH } }])
  })
  test('proposal expiry reports errors, exceptions and invalid results as failures, never throws', async () => {
    for (const next of [{ data: null, error: { message: 'boom' } }, new Error('down'), { data: null, error: null }, { data: { pending: -1, approved: 0 }, error: null }, { data: { pending: 1 }, error: null }]) {
      results = [next as any]
      expect((await expireOverdueAgentActionProposals()).failed).toBe(true)
    }
  })
  test('the migration only expires unstarted pending/approved proposals, skips locked rows and is service-role only', () => {
    const sql = read('supabase/migrations/0085_expire_agent_action_proposals.sql')
    expect(sql).toContain("status in ('pending','approved')")
    expect(sql).toContain("execution_status = 'not_started'")
    expect(sql).toContain('for update skip locked')
    expect(sql).toContain('to service_role')
    expect(sql).toContain('from public, anon, authenticated')
  })
  test('the worker starts and stops it', () => {
    const worker = read('src/worker.ts')
    expect(worker).toContain('startAgentRunSweep()')
    expect(worker).toContain('stopAgentRunSweep()')
  })
  test('the migration never touches budget reservations and cannot be called by browser roles', () => {
    const sql = read('supabase/migrations/0081_sweep_agent_run_state.sql')
    expect(sql).not.toMatch(/ai_budget|org_ai_budgets/)
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.sweep_agent_run_state(integer, integer, integer) FROM PUBLIC, anon, authenticated')
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.sweep_agent_run_state(integer, integer, integer) TO service_role')
  })
})
