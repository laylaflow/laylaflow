import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('agent action proposal safety', () => {
  test('migration stores immutable payloads, scopes proposals, and never executes providers', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0035_agent_action_proposals.sql'), 'utf8')
    expect(migration).toContain('create table if not exists public.agent_action_proposals')
    expect(migration).toContain('extensions.digest')
    expect(migration).toContain('idx_agent_action_proposals_idempotency')
    expect(migration).toContain('on conflict (run_id, credential_id, operation, payload_sha256) do nothing')
    expect(migration).toContain('prevent_agent_action_payload_mutation')
    expect(migration).toContain('new.action_payload is distinct from old.action_payload')
    expect(migration).toContain('new.title is distinct from old.title')
    expect(migration).toContain('revoke all on public.agent_action_proposals from public, anon, authenticated')
    expect(migration).toContain('run_scope_mismatch')
    expect(migration).toContain('credential_scope_mismatch')
    expect(migration).toContain('Intentionally no provider call or queue publication here')
  })

  test('agent write tools only create reviewed proposals and never execute integration operations', () => {
    const broker = fs.readFileSync(path.join(root, 'src/services/agent-tool-broker.ts'), 'utf8')
    expect(broker).toContain('SAFE_AGENT_PROPOSAL_OPERATIONS')
    expect(broker).toContain("google_sheets: ['append_row']")
    expect(broker).toContain("notion: ['create_page']")
    expect(broker).toContain("github: ['create_issue']")
    expect(broker).toContain("rpc('create_agent_action_proposal'")
    expect(broker).toContain('executed: false')
    expect(broker).not.toContain('execution is not enabled')
    const proposalBuilder = broker.slice(broker.indexOf('export async function buildAgentActionProposalTools'))
    expect(proposalBuilder).not.toContain('executeIntegrationOperation(')
  })

  test('review APIs enforce owner/admin, tenant scope, hash match and private payload projection', () => {
    const listRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/agent/proposals/route.ts'), 'utf8')
    const decisionRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/ai/agent/proposals/[id]/route.ts'), 'utf8')
    expect(listRoute).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(listRoute).toContain(".eq('org_id', ctx.orgId)")
    expect(listRoute).toContain('redactSensitive(action_payload)')
    expect(listRoute).toContain('action_preview')
    expect(decisionRoute).toContain("p_expected_payload_sha256: input.payloadSha256")
    expect(decisionRoute).toContain('executionStarted: false')
  })

  test('playground clearly states approvals do not execute external actions', () => {
    const ui = fs.readFileSync(path.join(root, 'src/components/agents/agent-playground-page.tsx'), 'utf8')
    expect(ui).toContain('Pending agent action proposals')
    expect(ui).toContain('Approved action proposals')
    expect(ui).toContain('Approve')
    expect(ui).toContain('Inspect redacted action arguments')
  })
})
