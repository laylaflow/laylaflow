import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('recorded execution replay inspection', () => {
  test('persists branch-specific skip reasons through the fenced checkpoint RPC', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0054_explainable_execution_checkpoints.sql'), 'utf8')
    expect(engine).toContain("code: 'BRANCH_NOT_SELECTED'")
    expect(engine).toContain('p_skip_reason: skipReason')
    expect(engine).toContain('selectedBranch,')
    expect(migration).toContain('p_skip_reason jsonb default null')
    expect(migration).toContain('worker_lease_id')
    expect(migration).toContain('coalesce(p_skip_reason')
  })

  test('inspector reads persisted branch outputs and skip reasons without invoking workflow execution', () => {
    const page = fs.readFileSync(path.join(root, 'src/components/executions/execution-detail-page.tsx'), 'utf8')
    expect(page).toContain('Recorded branch decision')
    expect(page).toContain('Why this step was skipped')
    expect(page).toContain('Read from the persisted node output')
    expect(page).toContain('Inspect persisted checkpoints in execution order')
    expect(page).not.toContain('runWorkflowExecution(')
  })

  test('inspection remains separate from the explicit new-execution replay action', () => {
    const page = fs.readFileSync(path.join(root, 'src/components/executions/execution-detail-page.tsx'), 'utf8')
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    expect(page).toContain('/api/v1/executions/${encodeURIComponent(execution.id)}/replay')
    expect(engine).toContain('export async function replayExecution')
    expect(engine).toContain('replayOf: executionId')
  })
})
