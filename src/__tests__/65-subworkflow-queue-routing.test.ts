import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { mergeWorkflowNodeOutput } from '../services/workflow-context'
import { executionQueueFor, normalizeExecutionTriggerData, SUBWORKFLOW_MAX_DEPTH, SUBWORKFLOW_QUEUE_NAMES } from '@/services/execution-queue-routing'

const root = process.cwd()

describe('depth-isolated sub-workflow queues', () => {
  test('routes only internal child executions to their matching depth lane', () => {
    expect(executionQueueFor('manual', { __flowpilot_subflow_depth: 1 })).toBe('executions')
    expect(executionQueueFor('webhook', { __flowpilot_subflow_depth: 2 })).toBe('executions')
    expect(executionQueueFor('sub_workflow', { __flowpilot_subflow_depth: 1 })).toBe('sub-workflows-1')
    expect(executionQueueFor('sub_workflow', { __flowpilot_subflow_depth: 2 })).toBe('sub-workflows-2')
    expect(executionQueueFor('sub_workflow', { __flowpilot_subflow_depth: 3 })).toBe('sub-workflows-3')
  })

  test('bounds routing to the same maximum nesting depth enforced by the executor', () => {
    expect(SUBWORKFLOW_MAX_DEPTH).toBe(3)
    expect(SUBWORKFLOW_QUEUE_NAMES).toEqual(['sub-workflows-1', 'sub-workflows-2', 'sub-workflows-3'])
    expect(executionQueueFor('sub_workflow', {})).toBe('sub-workflows-1')
    expect(() => executionQueueFor('sub_workflow', { __flowpilot_subflow_depth: 99 })).toThrow('Invalid internal sub-workflow nesting depth')
    expect(() => executionQueueFor('sub_workflow', { __flowpilot_subflow_depth: 0 })).toThrow('Invalid internal sub-workflow nesting depth')
    expect(() => executionQueueFor('sub_workflow', { __flowpilot_subflow_depth: 1.5 })).toThrow('Invalid internal sub-workflow nesting depth')
  })

  test('execution enqueue and both recovery scans preserve the child queue lane', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    expect(engine).toContain("normalizeExecutionTriggerData(params.triggeredBy, validatedTriggerData)")
    expect(engine).toContain("enqueue(executionQueueFor(params.triggeredBy, safeTriggerData)")
    expect(worker).toContain('for (const queueName of SUBWORKFLOW_QUEUE_NAMES)')
    expect(worker).toContain('executionQueueFor(triggeredBy, triggerData)')
    expect(worker).toContain('await requeue(executionQueueFor(triggeredBy, triggerData), executionId, jobData)')
    expect(worker).toContain('await requeue(executionQueueFor(triggeredBy, triggerData), recoveryJobId, jobData)')
  })
  test('stale parent recovery only resumes persisted sub-workflow children and keeps provider actions fail-closed', () => {
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0057_subworkflow_parent_recovery.sql'), 'utf8')
    expect(migration).toContain("where n.node_type <> 'sub_workflow'")
    expect(migration).toContain("'SUBWORKFLOW_PARENT_RECOVERY'")
    expect(migration).toContain("'WORKER_CRASH_DURING_NODE'")
    expect(migration).toContain("'outcome', 'child_persisted'")
    expect(migration).toContain("'outcome', 'unknown'")
  })

  test('parent recovery reattaches to the persisted child instead of spawning another child', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    expect(engine).toContain(".contains('trigger_data', { parentExecutionId, parentNodeId: node.id })")
    expect(engine).toContain(".order('created_at', { ascending: false })")
    expect(engine).toContain('if (existingChild?.id)')
    expect(engine).toContain('childId = String(existingChild.id)')
  })

  test('transient child status read failures never cancel an unobserved child execution', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    expect(engine).toContain('let childStatusReadFailed = false')
    expect(engine).toContain('error: childStatusError')
    expect(engine).toContain(".eq('id', childId).eq('project_id', parentProjectId)")
    expect(engine).toContain("code: 'SUBWORKFLOW_STATUS_UNAVAILABLE'")
    expect(engine).toContain('if (childStatusReadFailed)')
    expect(engine).toContain('the child was left running for safe reconciliation')
    expect(engine).toContain('A recovered parent can reattach using the durable')
  })

  test('parent sub-workflow result retains child failure context and diagnostics', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    expect(engine).toContain('context: childContext')
    expect(engine).toContain('failureMessage')
    expect(engine).toContain("typeof childErrorData.code === 'string'")
    expect(engine).toContain("code: 'SUBWORKFLOW_FAILED'")
  })

  test('cancellation uses an atomic, lease-independent database tree transition', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0120_atomic_execution_tree_cancellation.sql'), 'utf8')
    expect(engine).toContain("rpc('cancel_execution_tree'")
    expect(engine).toContain('requestExecutionAbort(row.execution_id)')
    expect(migration).toContain('with recursive tree')
    expect(migration).toContain('parent.depth < 3')
    expect(migration).toContain("'pending', 'running', 'interrupted', 'waiting'")
    expect(migration).toContain('order by id')
    expect(migration).toContain("'EXECUTION_OUTCOME_UNKNOWN'")
  })

  test('timeout cleanup retries descendant cancellation after transient failure', () => {
    const cleanup = fs.readFileSync(path.join(root, 'src/services/stuck-execution-cleanup.ts'), 'utf8')
    expect(cleanup).toContain("rpc('reconcile_timed_out_execution_trees'")
    expect(cleanup).toContain("rpc('reconcile_cancelled_execution_trees'")
    expect(cleanup).toContain('await cancelExecution(id)')
    expect(cleanup).toContain('reconciliation will retry')
  })


  test('node outputs cannot forge nested depth or replace the original trigger payload', () => {
    const originalTrigger = { external: 'value' }
    const merged = mergeWorkflowNodeOutput(
      { triggerData: originalTrigger, __flowpilot_subflow_depth: 2 },
      'transform-1',
      {
        __flowpilot_subflow_depth: 0,
        __flowpilot_forged: true,
        triggerData: { forged: true },
        result: 42,
      },
    )
    expect(merged.__flowpilot_subflow_depth).toBe(2)
    expect(merged.__flowpilot_forged).toBeUndefined()
    expect(merged.triggerData).toBe(originalTrigger)
    expect(merged.result).toBe(42)
    expect(merged['transform-1']).toMatchObject({ __flowpilot_subflow_depth: 0 })
  })

  test('execution context depth is range-checked and cannot diverge from the persisted trigger marker', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    expect(engine).toContain("throw new Error('Invalid persisted sub-workflow nesting depth')")
    expect(engine).toContain("throw new Error('Persisted execution context has an invalid sub-workflow nesting depth')")
    expect(engine).toContain('persistedDepth !== inheritedSubworkflowDepth')
  })

  test('promotes inherited depth from child trigger data into execution context', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    expect(engine).toContain('const inheritedSubworkflowDepth = rawInheritedDepth === undefined ? 0 : rawInheritedDepth')
    expect(engine).toContain('Number.isSafeInteger(inheritedSubworkflowDepth)')
    expect(engine).toContain('context = { ...context, __flowpilot_subflow_depth: inheritedSubworkflowDepth }')
    expect(engine).toContain('const depthRaw = context.__flowpilot_subflow_depth')
  })

})


describe('sub-workflow depth trust boundary', () => {
  test('external triggers cannot forge or reset the internal nesting marker', () => {
    for (const triggeredBy of ['manual', 'webhook', 'schedule', 'api']) {
      const normalized = normalizeExecutionTriggerData(triggeredBy, {
        payload: 'kept',
        __flowpilot_subflow_depth: -1,
      })
      expect(normalized).toEqual({ payload: 'kept' })
    }
  })

  test('internal child executions preserve only valid positive bounded depths', () => {
    expect(normalizeExecutionTriggerData('sub_workflow', {}).__flowpilot_subflow_depth).toBe(1)
    expect(normalizeExecutionTriggerData('sub_workflow', { __flowpilot_subflow_depth: 1 }).__flowpilot_subflow_depth).toBe(1)
    expect(normalizeExecutionTriggerData('sub_workflow', { __flowpilot_subflow_depth: 2 }).__flowpilot_subflow_depth).toBe(2)
    expect(normalizeExecutionTriggerData('sub_workflow', { __flowpilot_subflow_depth: 3 }).__flowpilot_subflow_depth).toBe(3)
  })

  test('invalid internal depth cannot bypass the maximum nesting guard', () => {
    for (const depth of [-1, 0, 1.5, 4, Number.MAX_SAFE_INTEGER + 1, '2']) {
      expect(() => normalizeExecutionTriggerData('sub_workflow', {
        __flowpilot_subflow_depth: depth,
      })).toThrow('Invalid internal sub-workflow nesting depth')
    }
  })
})
