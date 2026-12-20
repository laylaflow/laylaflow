import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeQueueManager, createWorker, enqueue, getJobStatus, requeue } from '@/services/queue-manager'
import crypto from 'node:crypto'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

// These are source-contract regression tests. They do not replace PostgreSQL / Redis
// integration tests, which must run in CI against a real test database and queue.
describe('human approval lifecycle contracts', () => {
  it('creates the approval, waiting node, and waiting execution in one database transaction', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0032_transactional_human_approvals.sql'), 'utf8')
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    expect(migration).toContain('create or replace function public.pause_execution_for_approval')
    expect(migration).toContain("status = 'waiting', resume_token = gen_random_uuid()::text")
    expect(engine).toContain("rpc('pause_execution_for_approval'")
    expect(engine).not.toContain("from(TABLES.human_approvals).insert({\n        id: `apr-")
  })

  it('makes rejection terminal and does not enqueue a rejected execution', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0032_transactional_human_approvals.sql'), 'utf8')
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/approvals/[id]/route.ts'), 'utf8')
    expect(migration).toContain("'APPROVAL_REJECTED'")
    expect(migration).toContain("set status = 'cancelled'")
    expect(route).toContain("if (!shouldResume) return ok({ approval, executionStatus: 'cancelled', resumed: false })")
  })

  it('can recover a pending execution when the previous queue job is completed', () => {
    const queue = fs.readFileSync(path.join(root, 'src/services/queue-manager.ts'), 'utf8')
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    expect(queue).toContain('await existing.remove()')
    expect(worker).toContain("if (['completed', 'failed', 'cancelled', 'timeout', 'waiting'].includes(String(execution.status)))")
    expect(worker).toContain("existingJob?.status === 'delayed') continue")
  })

  it('enforces owner/admin authorization in the API and exposes the real inbox', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/approvals/[id]/route.ts'), 'utf8')
    const list = fs.readFileSync(path.join(root, 'src/app/api/v1/approvals/route.ts'), 'utf8')
    const ui = fs.readFileSync(path.join(root, 'src/components/approvals/approval-inbox-page.tsx'), 'utf8')
    expect(route).toContain("requireOrgRole(ctx, isManualHandoff ? ['owner', 'admin', 'member'] : ['owner', 'admin'])")
    expect(list).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
    // The page shows its words through the translation catalog; the English text lives in en.ts.
    const english = fs.readFileSync(path.join(root, 'src/lib/i18n/messages/en.ts'), 'utf8')
    expect(ui).toContain("t('approvals.title')")
    expect(ui).toContain("t('approvals.tabHistory')")
    expect(english).toContain("'approvals.title': 'Approval inbox'")
    expect(english).toContain("'approvals.tabHistory': 'Decision history'")
  })
})


describe('durable queue resume behavior', () => {
  it('re-publishes a completed in-memory job after its durable execution returns to pending', async () => {
    const oldRedisUrl = process.env.REDIS_URL
    const oldNodeEnv = process.env.NODE_ENV
    const env = process.env as { NODE_ENV?: string }
    delete process.env.REDIS_URL
    env.NODE_ENV = 'test'
    await closeQueueManager()

    const queueName = `approval-resume-${crypto.randomUUID()}`
    const jobId = `approval-resume-${crypto.randomUUID()}`
    let executions = 0
    const waitFor = async (predicate: () => boolean | Promise<boolean>) => {
      const deadline = Date.now() + 3000
      while (Date.now() < deadline) {
        if (await predicate()) return
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      throw new Error('Timed out waiting for queue job state')
    }

    try {
      await enqueue(queueName, { executionId: 'exec-test' }, { jobId })
      await createWorker(queueName, async () => { executions += 1; return executions }, { concurrency: 1 })
      await waitFor(async () => executions === 1 && (await getJobStatus(jobId))?.status === 'completed')

      await requeue(queueName, jobId, { executionId: 'exec-test', triggeredBy: 'approval_resume' })
      await waitFor(async () => executions === 2 && (await getJobStatus(jobId))?.status === 'completed')
    } finally {
      await closeQueueManager()
      if (oldRedisUrl === undefined) delete process.env.REDIS_URL
      else process.env.REDIS_URL = oldRedisUrl
      if (oldNodeEnv === undefined) delete env.NODE_ENV
      else env.NODE_ENV = oldNodeEnv
    }
  })
})
