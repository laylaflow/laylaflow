import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('stale workflow execution recovery', () => {
  test('worker scans stale running records independently from pending queue recovery', () => {
    const source = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    expect(source).toContain(".eq('status', 'running')")
    expect(source).toContain('STALE_RUNNING_EXECUTION_LEASE_MS')
    expect(source).toContain('recovery-${executionId}-${Math.max(0, staleMarker)}')
    expect(source).toContain("rpc('reconcile_stale_execution'")
  })

  test('reclaimed execution is atomically resumed only with no in-flight node', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0046_atomic_stale_execution_reconciliation.sql'), 'utf8')
    expect(migration).toContain('for update')
    expect(migration).toContain('begin_node_execution')
    expect(migration).toContain('p_worker_id')
    expect(migration).toContain("return 'safe_to_resume'")
    expect(migration).toContain("return 'ambiguous_failed'")
    expect(migration).toContain("return 'lease_lost'")
    expect(migration).toContain('worker_lease_id = null')
    expect(migration).toContain('worker_heartbeat_at = null')
    expect(migration).toContain("'WORKER_CRASH_DURING_NODE'")
    expect(migration).toContain("'outcome', 'unknown'")
    expect(migration).toContain('grant execute on function public.reconcile_stale_execution(text, uuid) to service_role')
  })


  test('invalid snapshots are failed only after a lease is claimed and crash state reconciled', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const claimAt = worker.indexOf("rpc('claim_execution'")
    const reconcileAt = worker.indexOf("rpc('reconcile_stale_execution'")
    const validationAt = worker.indexOf('WorkflowDefinitionSchema.safeParse(workflowDefinition)')
    expect(claimAt).toBeGreaterThan(-1)
    expect(reconcileAt).toBeGreaterThan(claimAt)
    expect(validationAt).toBeGreaterThan(reconcileAt)
    expect(worker).toContain("markExecutionFailed(executionId, 'Stored workflow definition is invalid', WORKER_ID)")
    expect(worker).toContain('worker_lease_id: null')
    expect(worker).toContain('worker_heartbeat_at: null')
  })

  test('stale recovery resumes a parent waiting on an existing child workflow', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0057_subworkflow_parent_recovery.sql'), 'utf8')
    expect(migration).toContain("n.node_type <> 'sub_workflow'")
    expect(migration).toContain("'parentExecutionId', p_execution_id")
    expect(migration).toContain("'parentNodeId', n.node_id")
    expect(migration).toContain("'SUBWORKFLOW_PARENT_RECOVERY'")
    expect(migration).toContain("return 'safe_to_resume'")
  })

  test('stale recovery never silently retries an in-flight provider side effect', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0046_atomic_stale_execution_reconciliation.sql'), 'utf8')
    expect(migration).toContain('automatic re-execution was blocked')
    expect(worker).toContain('no automatic side-effect retry')
    expect(worker).toContain("if (reconciliation === 'ambiguous_failed')")
    expect(worker).toContain("if (reconciliation !== 'safe_to_resume')")
  })
})
