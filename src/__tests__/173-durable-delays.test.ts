import { describe, it, expect } from 'bun:test'
import fs from 'node:fs'
import { DURABLE_DELAY_THRESHOLD_SECONDS, DURABLE_DELAY_MAX_SECONDS } from '@/services/execution-engine'

describe('durable delay boundaries', () => {
  it('delays up to one minute stay in-process; durable waits are bounded at one day', () => {
    expect(DURABLE_DELAY_THRESHOLD_SECONDS).toBe(60)
    expect(DURABLE_DELAY_MAX_SECONDS).toBe(86_400)
  })
})

describe('durable delay storage contract', () => {
  it('migration 0112 adds the wait state columns, partial index and both transactional RPCs', () => {
    const sql = fs.readFileSync('supabase/migrations/0112_durable_delays.sql', 'utf8')
    expect(sql).toContain('add column if not exists wait_kind text')
    expect(sql).toContain('add column if not exists resume_at timestamptz')
    expect(sql).toContain('executions_due_delay_waits_idx')
    expect(sql).toContain("where status = 'waiting' and wait_kind = 'delay'")
    expect(sql).toContain('create or replace function public.pause_execution_for_wait(')
    expect(sql).toContain('create or replace function public.resume_due_delay_waits(p_limit integer default 25)')
    // Lease/current-node fencing mirrors the approval pause; the sweep is skip-locked and bounded.
    expect(sql).toContain("execution_row.worker_lease_id is distinct from p_worker_id")
    expect(sql).toContain('for update skip locked')
    expect(sql).toContain('least(coalesce(p_limit, 25), 100)')
    expect(sql).not.toContain('disable row level security')
    expect(sql).toContain('grant execute on function public.pause_execution_for_wait')
    expect(sql).toContain('grant execute on function public.resume_due_delay_waits')
  })

  it('the resume RPC completes the wait checkpoint with the recorded output and merges context like a normal node completion', () => {
    const sql = fs.readFileSync('supabase/migrations/0112_durable_delays.sql', 'utf8')
    expect(sql).toContain("'delayedAt'")
    // Mirror of mergeWorkflowNodeOutput: keyed by node id, at the root, protected keys re-pinned.
    expect(sql).toContain("key = 'triggerData' or key like '\\_\\_laylaflow\\_%'")
    expect(sql).toContain('4194304')
    // An invariant breach fails loudly instead of looping.
    expect(sql).toContain('WAIT_CHECKPOINT_MISSING')
  })

  it('the SQL regression suite is wired into both disposable-database harnesses', () => {
    const ci = fs.readFileSync('.github/workflows/ci.yml', 'utf8')
    const script = fs.readFileSync('scripts/test-disposable-db.mjs', 'utf8')
    expect(ci).toContain('scripts/test-disposable-db.mjs') // CI delegates to the canonical harness; the file list is asserted against it
    expect(script).toContain("'supabase/tests/0103_durable_delays.sql'")
  })
})

describe('engine and worker wiring contract', () => {
  const engine = fs.readFileSync('src/services/execution-engine.ts', 'utf8')
  const worker = fs.readFileSync('src/services/execution-worker.ts', 'utf8')

  it('the engine intercepts long delays before node dispatch, after the approval pause, and returns mid-loop', () => {
    const approvalPause = engine.indexOf("supabaseAdmin.rpc('pause_execution_for_approval'")
    const waitPause = engine.indexOf("supabaseAdmin.rpc('pause_execution_for_wait'")
    const beginNode = engine.indexOf("supabaseAdmin.rpc('begin_node_execution'")
    expect(approvalPause).toBeGreaterThan(-1)
    expect(waitPause).toBeGreaterThan(approvalPause)
    expect(beginNode).toBeGreaterThan(waitPause)
    expect(engine).toContain('rawDelaySeconds > DURABLE_DELAY_THRESHOLD_SECONDS')
    expect(engine).toContain("new Date(Date.now() + durableSeconds * 1000).toISOString()")
    expect(engine).toContain("p_worker_id: workerLeaseId || null")
    // The engine does not dispatch the node itself after the pause: it returns like the approval path.
    const waitBlock = engine.slice(waitPause, beginNode)
    expect(waitBlock).toContain('clearExecutionCredentialCache(executionId)')
    expect(waitBlock).toContain('return')
  })

  it('the worker sweep claims due waits through the RPC and republishes with a deterministic per-wait job id', () => {
    expect(worker).toContain("supabaseAdmin.rpc('resume_due_delay_waits', { p_limit: WAIT_RESUME_BATCH_LIMIT })")
    expect(worker).toContain('`wait-resume-${executionId}-${resumeAtMs}`')
    expect(worker).toContain('await requeue(executionQueueFor(triggeredBy, triggerData), resumeJobId, jobData)')
    expect(worker).toContain('const WAIT_RESUME_SCAN_INTERVAL_MS = 30_000')
    expect(worker).toContain('const WAIT_RESUME_BATCH_LIMIT = 25')
    // Sweep starts with the worker and stops with it.
    expect(worker).toContain('await resumeDueDelayWaits()')
    expect(worker).toContain('await resumeDueIteratorWaits()')
    expect(worker).toContain('waitResumeTimer = setInterval(() => { void resumeDueDelayWaits(); void resumeDueIteratorWaits() }, WAIT_RESUME_SCAN_INTERVAL_MS)')
    expect(worker).toContain('if (waitResumeTimer) { clearInterval(waitResumeTimer); waitResumeTimer = null }')
  })
})
