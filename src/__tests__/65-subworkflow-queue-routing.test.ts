import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { executionQueueFor, SUBWORKFLOW_MAX_DEPTH, SUBWORKFLOW_QUEUE_NAMES } from '@/services/execution-queue-routing'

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
    expect(executionQueueFor('sub_workflow', { __flowpilot_subflow_depth: 99 })).toBe('sub-workflows-3')
    expect(executionQueueFor('sub_workflow', { __flowpilot_subflow_depth: 0 })).toBe('sub-workflows-1')
  })

  test('execution enqueue and both recovery scans preserve the child queue lane', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    expect(engine).toContain("enqueue(executionQueueFor(params.triggeredBy, safeTriggerData)")
    expect(worker).toContain('for (const queueName of SUBWORKFLOW_QUEUE_NAMES)')
    expect(worker).toContain('executionQueueFor(triggeredBy, triggerData)')
    expect(worker).toContain('await requeue(executionQueueFor(triggeredBy, triggerData), executionId, jobData)')
    expect(worker).toContain('await requeue(executionQueueFor(triggeredBy, triggerData), recoveryJobId, jobData)')
  })
  test('promotes inherited depth from child trigger data into execution context', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    expect(engine).toContain('const inheritedSubworkflowDepth = Number.isSafeInteger(triggerData.__flowpilot_subflow_depth)')
    expect(engine).toContain('context = { ...context, __flowpilot_subflow_depth: inheritedSubworkflowDepth }')
    expect(engine).toContain('const depthRaw = context.__flowpilot_subflow_depth')
  })

})