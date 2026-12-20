import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dir, '..', '..')

describe('transactional approval authority', () => {
  const migration = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261214190000_revalidate_approval_authority.sql'),
    'utf8',
  )
  const route = fs.readFileSync(
    path.join(root, 'src/app/api/v1/approvals/[id]/route.ts'),
    'utf8',
  )

  it('requires an active membership row locked against concurrent revocation', () => {
    expect(migration).toContain("m.status = 'active'")
    expect(migration).toContain('m.user_id = p_approver_id')
    expect(migration).toContain('for share;')
    expect(migration).toContain("'approver_not_authorized'")
    expect(migration).toContain("auth.role(), '') <> 'service_role'")
    expect(migration).toContain("set search_path = ''")
  })

  it('enforces role policy inside the RPC, including social handoff exception', () => {
    expect(migration).toContain("is_social_handoff :=\n    coalesce(approval_row.request_data -> 'manual_handoff' ->> 'type', '') = 'social'")
    expect(migration).toContain("approver_role not in ('owner', 'admin', 'member')")
    expect(migration).toContain("approver_role not in ('owner', 'admin')")
  })

  it('drops the legacy five-argument RPC overload so five-argument calls cannot bypass the hardened body', () => {
    expect(migration).toContain(
      'drop function if exists public.resolve_human_approval(text, text, uuid, text, jsonb);',
    )
    expect(migration).toContain(
      'create or replace function public.resolve_human_approval(\n  p_approval_id text,\n  p_org_id text,\n  p_approver_id uuid,\n  p_status text,\n  p_response_data jsonb,\n  p_max_iterations integer default null,\n  p_allow_rejected_loop boolean default null',
    )
  })

  it('dispatches approval resumes at least once while the database lease prevents duplicate execution', () => {
    const approvalRoute = fs.readFileSync(
      path.join(root, 'src/app/api/v1/approvals/[id]/route.ts'),
      'utf8',
    )
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const queue = fs.readFileSync(path.join(root, 'src/services/queue-manager.ts'), 'utf8')

    expect(approvalRoute).toContain("await requeue('executions', executionId, {")
    expect(approvalRoute).toContain('resumePendingRecovery: true')
    expect(worker).toContain("rpc('claim_execution'")
    expect(worker).toContain('if (!claimResult)')
    expect(worker).toContain("['completed', 'failed', 'cancelled', 'timeout', 'waiting']")
    expect(queue).toContain('const existing = await queue.getJob(jobId)')
    expect(queue).toContain("if (['active', 'waiting', 'delayed'].includes(state)) return existing.id ?? jobId")
  })

  it('maps transactional authorization denial to HTTP 403', () => {
    expect(route).toContain("case 'approver_not_authorized': return forbidden(")
  })
})
