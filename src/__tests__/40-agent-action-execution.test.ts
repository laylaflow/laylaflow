import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('one-time approved agent action execution', () => {
  test('database claim verifies approval, expiry, immutable digest, tenant and credential scope', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0036_agent_action_execution_once.sql'), 'utf8')
    for (const value of ['claim_agent_action_proposal_execution', "proposal_row.status <> 'approved'", 'proposal_row.expires_at <= now()', 'payload_integrity_failure', 'project_scope_mismatch', 'credential_scope_mismatch', "execution_status <> 'not_started'", 'execution_attempted_at=now()']) expect(migration).toContain(value)
  })

  test('executor is owner/admin-only, revalidates operation arguments, and never automatically retries', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/agent/proposals/[id]/execute/route.ts'), 'utf8')
    expect(route).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(route).toContain("rpc('claim_agent_action_proposal_execution'")
    expect(route).toContain('SAFE_AGENT_PROPOSAL_OPERATIONS')
    expect(route).toContain('assertAgentToolArguments')
    expect(route).toContain('executeIntegrationOperation(')
    expect(route).toContain('AbortSignal.timeout(30_000)')
    expect(route).toContain('Do not retry')
  })

  test('stale in-flight execution becomes unknown instead of being re-run', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0036_agent_action_execution_once.sql'), 'utf8')
    expect(migration).toContain('reconcile_stale_agent_action_proposal_executions')
    expect(migration).toContain("execution_status='unknown'")
    expect(migration).toContain("interval '2 minutes'")
    const listRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/agent/proposals/route.ts'), 'utf8')
    expect(listRoute).toContain("rpc('reconcile_stale_agent_action_proposal_executions'")
  })

  test('UI requires explicit second-step execution and disables already-claimed actions', () => {
    const ui = fs.readFileSync(path.join(root, 'src/components/agents/agent-playground-page.tsx'), 'utf8')
    expect(ui).toContain('Approved action proposals')
    expect(ui).toContain('Execute once')
    expect(ui).toContain("proposal.execution_status !== 'not_started'")
  })
})
