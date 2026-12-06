import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const sql = readFileSync('supabase/migrations/0239_proposal_approver_still_authorized.sql', 'utf8')
const route = readFileSync('src/app/api/v1/ai/agent/proposals/[id]/execute/route.ts', 'utf8')

describe('approver must still be authorized at execution', () => {
  it('refuses when the reviewer is missing, inactive or below owner/admin', () => {
    expect(sql).toContain('proposal_row.reviewed_by is null')
    expect(sql).toMatch(/m\.user_id = proposal_row\.reviewed_by[\s\S]*m\.status = 'active'[\s\S]*m\.role in \('owner','admin'\)/)
    expect(sql).toContain("'approver_not_authorized'")
  })
  it('checks before the claim changes anything', () => {
    expect(sql.indexOf("'approver_not_authorized'")).toBeLessThan(sql.indexOf("execution_status='running'"))
  })
  it('keeps every earlier safeguard in the claim function', () => {
    for (const guard of ['proposal_not_approved', 'proposal_expired', 'payload_hash_mismatch', 'payload_integrity_failure', 'execution_already_claimed', 'different_executor_required', 'project_scope_mismatch', 'credential_scope_mismatch', 'for update'])
      expect(sql).toContain(guard)
    expect(sql).toContain('grant execute on function public.claim_agent_action_proposal_execution(uuid,text,uuid,text) to service_role;')
    expect(sql).toContain('from public, anon, authenticated;')
  })
  it('tells the caller what happened and documents a rollback', () => {
    expect(route).toContain("claim.error === 'approver_not_authorized'")
    expect(sql).toContain('Rollback')
  })
})
