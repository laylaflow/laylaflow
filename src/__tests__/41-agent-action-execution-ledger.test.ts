import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('durable agent action execution ledger', () => {
  test('execution events are metadata-only, tenant scoped, private, and indexed', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0037_agent_action_execution_ledger.sql'), 'utf8')
    for (const value of [
      'agent_action_execution_events', "'claimed','succeeded','failed','unknown','interrupted'",
      'payload_sha256', 'result_code', 'duration_ms', 'enable row level security',
      'revoke all on public.agent_action_execution_events from public, anon, authenticated',
      'contains no action arguments, provider responses, prompts, or credentials',
      'agent_action_execution_events_append_only', 'agent_action_execution_events_no_truncate',
      'before truncate on public.agent_action_execution_events', 'agent action execution events are append-only',
    ]) expect(migration).toContain(value)
    expect(migration).toContain("values(proposal_row.id,p_org_id,'claimed'")
    expect(migration).toContain('insert into public.agent_action_execution_events')
  })

  test('claim, finish, and stale reconciliation write ledger entries atomically', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0037_agent_action_execution_ledger.sql'), 'utf8')
    expect(migration).toContain('create or replace function public.claim_agent_action_proposal_execution')
    expect(migration).toContain('create or replace function public.finish_agent_action_proposal_execution')
    expect(migration).toContain('create or replace function public.reconcile_stale_agent_action_proposal_executions')
    expect(migration).toContain("'EXECUTION_INTERRUPTED_OUTCOME_UNKNOWN'")
    expect(migration).toContain('with stale as (')
    expect(migration).toContain('logged as (')
  })

  test('owner/admin proposal inbox returns only bounded metadata audit events', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/agent/proposals/route.ts'), 'utf8')
    expect(route).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(route).toContain("from('agent_action_execution_events')")
    expect(route).toContain(".eq('org_id', ctx.orgId)")
    expect(route).toContain('.limit(500)')
    expect(route).toContain('execution_events: eventsByProposal')
    expect(route).not.toContain('provider_response')
  })

  test('UI displays event timeline without enabling retries', () => {
    const ui = fs.readFileSync(path.join(root, 'src/components/agents/agent-playground-page.tsx'), 'utf8')
    expect(ui).toContain('Execution audit timeline')
    expect(ui).toContain('Metadata only; no arguments or provider response bodies are stored.')
    expect(ui).toContain("proposal.execution_status !== 'not_started'")
  })
})


describe('agent action execution recovery invariants', () => {
  test('ambiguous provider outcomes remain non-retryable and stale claims are reconciled, not replayed', () => {
    const executeRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/agent/proposals/[id]/execute/route.ts'), 'utf8')
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0037_agent_action_execution_ledger.sql'), 'utf8')
    expect(executeRoute).toContain("'unknown', 'PROVIDER_OUTCOME_UNKNOWN'")
    expect(executeRoute).toContain('Do not retry; reconcile with the provider')
    expect(executeRoute).toContain('AbortSignal.timeout(30_000)')
    expect(migration).toContain("execution_status='unknown'")
    expect(migration).toContain("execution_status='running'")
    expect(migration).toContain("'interrupted'")
    expect(migration).toContain('execution_started_by=p_executor_id')
  })

  test('claim is a single guarded state transition and finalization is bound to its executor', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0037_agent_action_execution_ledger.sql'), 'utf8')
    expect(migration).toContain('where id = p_proposal_id and org_id = p_org_id for update')
    expect(migration).toContain("proposal_row.execution_status <> 'not_started'")
    expect(migration).toContain("where id=p_proposal_id and org_id=p_org_id and execution_status='running'")
    expect(migration).toContain('and execution_started_by=p_executor_id')
    expect(migration).toContain("insert into public.agent_action_execution_events(proposal_id,org_id,event_type,actor_id,payload_sha256,result_code,duration_ms)")
  })
})
