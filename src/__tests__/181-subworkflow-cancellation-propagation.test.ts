import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('sub-workflow cancellation propagation', () => {
  test('child cancellation failures are logged with parent and child identity', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const start = engine.indexOf('async function cancelSubWorkflowChild')
    const end = engine.indexOf('// Full workflow execution (topological)', start)
    const helper = engine.slice(start, end)

    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    expect(helper).toContain('await cancelExecution(childExecutionId)')
    expect(helper).toContain('parentExecutionId')
    expect(helper).toContain('childExecutionId')
    expect(helper).toContain('reason')
    expect(helper).toContain('logger.error')
    expect(helper).toContain('return false')
    expect(helper).not.toContain('.catch(() => {})')
  })

  test('parent cancellation does not silently report a clean child cancellation after failure', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const start = engine.indexOf('async function executeSubWorkflow')
    const end = engine.indexOf('async function cancelSubWorkflowChild', start)
    const subWorkflow = engine.slice(start, end)

    expect(subWorkflow).toContain("cancelSubWorkflowChild(parentExecutionId, childId, 'parent_cancelled')")
    expect(subWorkflow).toContain("code: 'SUBWORKFLOW_CANCELLATION_INCOMPLETE'")
    expect(subWorkflow).toContain("status: 'cancellation_pending'")
  })

  test('child timeout preserves its execution reference when cancellation is incomplete', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const start = engine.indexOf('async function executeSubWorkflow')
    const end = engine.indexOf('async function cancelSubWorkflowChild', start)
    const subWorkflow = engine.slice(start, end)

    expect(subWorkflow).toContain("cancelSubWorkflowChild(parentExecutionId, childId, 'child_timeout')")
    expect(subWorkflow).toContain('The child remains linked to this parent for reconciliation.')
    expect(subWorkflow).toContain("status: 'cancelled'")
    expect(subWorkflow).toContain("code: 'SUBWORKFLOW_TIMEOUT'")
  })
})
