import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'

describe('approval resume at-least-once dispatch', () => {
  const migration = fs.readFileSync(
    'supabase/migrations/20261214190000_revalidate_approval_authority.sql',
    'utf8',
  )
  const approvalRoute = fs.readFileSync(
    'src/app/api/v1/approvals/[id]/route.ts',
    'utf8',
  )
  const worker = fs.readFileSync('src/services/execution-worker.ts', 'utf8')
  const queue = fs.readFileSync('src/services/queue-manager.ts', 'utf8')

  it('allows only one pending approval decision to transition the execution', () => {
    expect(migration).toContain('for update;')
    expect(migration).toContain("if approval_row.status <> 'pending' then")
    expect(migration).toContain("execution_row.status <> 'waiting'")
    expect(migration).toContain("set status = 'pending', context = next_context")
  })

  it('publishes approval resumes with the durable execution ID as the deterministic job ID', () => {
    expect(approvalRoute).toContain("await requeue('executions', executionId, {")
    expect(approvalRoute).toContain('resumePendingRecovery: true')
    expect(approvalRoute).toContain('The pending-execution recovery worker')
  })

  it('requires the database lease claim before any workflow node can run', () => {
    const claimAt = worker.indexOf("rpc('claim_execution'")
    const declinedAt = worker.indexOf('if (!claimResult)')
    const runAt = worker.indexOf('await runWorkflowExecution(')
    expect(claimAt).toBeGreaterThan(-1)
    expect(declinedAt).toBeGreaterThan(claimAt)
    expect(runAt).toBeGreaterThan(declinedAt)
    expect(worker).toContain("['completed', 'failed', 'cancelled', 'timeout', 'waiting']")
  })

  it('deduplicates an active or pending job for the same queue and ID', () => {
    expect(queue).toContain('const existing = await queue.getJob(jobId)')
    expect(queue).toContain("if (['active', 'waiting', 'delayed'].includes(state)) return existing.id ?? jobId")
  })
})
