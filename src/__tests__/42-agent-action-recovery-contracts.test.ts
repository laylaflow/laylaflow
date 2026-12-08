import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
const route = read('src/app/api/v1/ai/agent/proposals/[id]/execute/route.ts')
const migration = read('supabase/migrations/0037_agent_action_execution_ledger.sql')
const listRoute = read('src/app/api/v1/ai/agent/proposals/route.ts')

describe('agent action crash and recovery contracts', () => {
  test('claim is committed before provider invocation and only a not-started proposal can be claimed', () => {
    const claimFn = migration.slice(migration.indexOf('create or replace function public.claim_agent_action_proposal_execution'), migration.indexOf('create or replace function public.finish_agent_action_proposal_execution'))
    expect(claimFn).toContain('for update')
    expect(claimFn).toContain("proposal_row.execution_status <> 'not_started'")
    expect(claimFn.indexOf("execution_status='running'")).toBeGreaterThan(-1)
    expect(route.indexOf("rpc('claim_agent_action_proposal_execution'")).toBeLessThan(route.indexOf('executeIntegrationOperation('))
    expect(route).toContain('execution_already_claimed')
  })

  test('provider timeout and thrown errors are ambiguous and never trigger an automatic second invocation', () => {
    expect(route).toContain('AbortSignal.timeout(30_000)')
    expect(route).toContain("'unknown', 'PROVIDER_OUTCOME_UNKNOWN'")
    expect(route).toContain('Do not retry; reconcile with the provider')
    expect(route).toContain('The provider outcome is ambiguous. Do not retry; reconcile with the provider before taking further action.')
    // The execute route has one provider invocation and contains no retry loop.
    expect((route.match(/executeIntegrationOperation\(/g) || []).length).toBe(1)
    expect(route).not.toMatch(/while\s*\([^)]*retry/i)
    expect(route).not.toMatch(/for\s*\([^;]*;[^;]*retry/i)
  })

  test('a provider success whose durable finalization fails is surfaced as do-not-retry', () => {
    const successIndex = route.indexOf("p_status: 'succeeded'")
    const failureIndex = route.indexOf('Provider action succeeded but durable result finalization failed')
    expect(successIndex).toBeGreaterThan(-1)
    expect(failureIndex).toBeGreaterThan(successIndex)
    expect(route.slice(failureIndex, failureIndex + 500)).toContain('Do not retry; reconcile with the provider.')
    expect(migration).toContain("execution_status='running'")
    expect(migration).toContain("execution_status='unknown'")
  })

  test('stale running claims transition to unknown with an append-only interruption event in one SQL statement', () => {
    const reconcile = migration.slice(migration.indexOf('create or replace function public.reconcile_stale_agent_action_proposal_executions'), migration.indexOf('revoke all on function public.claim_agent_action_proposal_execution'))
    expect(reconcile).toContain('with stale as (')
    expect(reconcile).toContain("execution_status='unknown'")
    expect(reconcile).toContain("'EXECUTION_INTERRUPTED_OUTCOME_UNKNOWN'")
    expect(reconcile).toContain("'interrupted'")
    expect(reconcile).toContain('insert into public.agent_action_execution_events')
    expect(reconcile).toContain("execution_status='running'")
    expect(reconcile).not.toContain("execution_status='not_started'")
  })

  test('reconciliation is organization scoped and history reads are bounded to the caller organization', () => {
    expect(listRoute).toContain("rpc('reconcile_stale_agent_action_proposal_executions', { p_org_id: ctx.orgId })")
    expect(listRoute).toContain("from('agent_action_execution_events')")
    expect(listRoute).toContain(".eq('org_id', ctx.orgId)")
    expect(listRoute).toContain('.limit(500)')
  })

  test('ledger cannot be mutated or truncated through ordinary SQL operations', () => {
    expect(migration).toContain('before update or delete on public.agent_action_execution_events')
    expect(migration).toContain('before truncate on public.agent_action_execution_events')
    expect(migration).toContain('revoke all on public.agent_action_execution_events from public, anon, authenticated')
  })
})
