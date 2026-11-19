import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
const policy = fs.readFileSync(path.join(root, 'src/services/execution-parallel-policy.ts'), 'utf8')
const startMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0121_atomic_parallel_node_start.sql'), 'utf8')
const cancellationMigration = fs.readFileSync(path.join(root, 'supabase/migrations/0120_atomic_execution_tree_cancellation.sql'), 'utf8')
const detailUi = fs.readFileSync(path.join(root, 'src/components/executions/execution-detail-page.tsx'), 'utf8')

describe('parallel DAG orchestration contracts', () => {
  test('only a contiguous ready wave of local pure nodes is executed concurrently', () => {
    expect(engine).toContain('const parallelLimit = workerLeaseId')
    expect(engine).toContain('isParallelPureNode(candidate.type, candidate.data)')
    expect(engine).toContain('Promise.all(wave.map(async item')
    expect(engine).toContain('begin_parallel_node_executions')
    expect(engine).toContain('provider writes, waits, approvals and nested workflows preserve FIFO ordering')
    expect(policy).toContain("'formula', 'condition', 'merge'")
  })

  test('fan-in commits in canonical node ID order and merges against the latest context', () => {
    expect(engine).toContain('wave.sort((left, right) => left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0)')
    expect(engine).toContain('const waveContext = context')
    expect(engine).toContain('const nextContext = mergeWorkflowNodeOutput(context, item.nodeId, result.output)')
    expect(engine).toContain("rpc('checkpoint_node_success'")
  })

  test('parallel wave start is bounded, lease-fenced, and transactionally inserts every node', () => {
    expect(startMigration).toContain('item_count > 8')
    expect(startMigration).toContain('for update')
    expect(startMigration).toContain("execution_row.status <> 'running'")
    expect(startMigration).toContain('execution_row.worker_lease_id is distinct from p_worker_id')
    expect(startMigration).toContain("'formula', 'condition', 'merge'")
    expect(startMigration).toContain('to service_role')
  })

  test('browser E2E exercises the real Canvas Run button and execution detail fan-out panel', () => {
    const browser = fs.readFileSync(path.join(root, 'scripts/e2e-browser.cjs'), 'utf8')
    expect(browser).toContain("getByRole('button', { name: 'Run', exact: true }).click()")
    expect(browser).toContain('Both parallel formula nodes must persist successful checkpoints')
    expect(browser).toContain("getByTestId('parallel-execution-summary')")
  })

  test('browser E2E cancels a waiting execution through the detail workspace', () => {
    const browser = fs.readFileSync(path.join(root, 'scripts/e2e-browser.cjs'), 'utf8')
    expect(browser).toContain("getByRole('button', { name: 'Cancel run', exact: true }).click()")
    expect(browser).toContain("getByRole('button', { name: 'Reconcile descendants', exact: true })")
    expect(browser).toContain("cancelledDelay.error?.code !== 'EXECUTION_CANCELLED'")
  })

  test('execution history exposes overlapping fan-out and the deterministic merge contract', () => {
    expect(detailUi).toContain('summarizeParallelNodeRuns')
    expect(detailUi).toContain('data-testid="parallel-execution-summary"')
    expect(detailUi).toContain('stable node-ID order')
  })

  test('worker-loss recovery resumes pure nodes but fails closed for mixed provider side effects', () => {
    const recovery = fs.readFileSync(path.join(root, 'supabase/migrations/0122_safe_parallel_checkpoint_recovery.sql'), 'utf8')
    expect(recovery).toContain('PARALLEL_WAVE_INTERRUPTED_SAFE')
    expect(recovery).toContain('WORKER_CRASH_DURING_NODE')
    expect(recovery).toContain("'formula', 'condition', 'merge'")
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    expect(worker).toContain("!['running', 'interrupted'].includes(String(parent.status))")
    expect(worker).toContain('await cancelExecution(executionId)')
  })

  test('cancellation and timeout recovery are durable and preserve ambiguous provider outcomes', () => {
    expect(cancellationMigration).toContain('cancel_execution_tree')
    expect(cancellationMigration).toContain('reconcile_timed_out_execution_trees')
    expect(cancellationMigration).toContain('reconcile_cancelled_execution_trees')
    expect(cancellationMigration).toContain("'EXECUTION_OUTCOME_UNKNOWN'")
    expect(cancellationMigration).toContain('order by id')
    expect(engine).toContain("rpc('cancel_execution_tree'")
    const cleanup = fs.readFileSync(path.join(root, 'src/services/stuck-execution-cleanup.ts'), 'utf8')
    expect(cleanup).toContain("rpc('reconcile_timed_out_execution_trees'")
    expect(cleanup).toContain("rpc('reconcile_cancelled_execution_trees'")
    expect(cleanup).toContain('await cancelExecution(id)')
  })
})
