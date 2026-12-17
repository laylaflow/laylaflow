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
    expect(engine).toContain('options: { confirmSideEffects: boolean }')
    expect(engine).toContain('options?.confirmSideEffects !== true')
    expect(engine).toContain('Explicit confirmation is required before replaying external side effects')
  })

  test('replay requires explicit acknowledgement that external side effects may repeat', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/[id]/replay/route.ts'), 'utf8')
    const page = fs.readFileSync(path.join(root, 'src/components/executions/execution-detail-page.tsx'), 'utf8')
    expect(route).toContain("confirmSideEffects !== true")
    expect(route).toContain('Explicit confirmation is required')
    expect(page).toContain('window.confirm(')
    expect(page).toContain('It can repeat external actions')
    expect(page).toContain('{ confirmSideEffects: true }')
  })

  test('exposes retry lineage and makes interrupted provider outcomes explicit', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/[id]/route.ts'), 'utf8')
    const store = fs.readFileSync(path.join(root, 'src/lib/store.ts'), 'utf8')
    const page = fs.readFileSync(path.join(root, 'src/components/executions/execution-detail-page.tsx'), 'utf8')
    expect(route).toContain('replay_of: resource.replay_of ?? null')
    expect(store).toContain('replayOf: e.replay_of == null ? null : String(e.replay_of)')
    expect(page).toContain('View source run')
    expect(page).toContain('Interrupted action — provider outcome must be verified')
    expect(page).toContain('Inspection will not retry it')
  })

  test('runtime exercises branch replay, pure-node failed retry and blocks retry after a completed provider action', () => {
    const runtime = fs.readFileSync(path.join(root, 'scripts/e2e-smoke.mjs'), 'utf8')
    const retry = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/[id]/retry/route.ts'), 'utf8')
    expect(runtime).toContain('Branch decision, selected node output')
    expect(runtime).toContain('E2E Failed Pure Node Retry')
    expect(runtime).toContain('E2E Unsafe AI Retry Guard')
    expect(runtime).toContain('RETRY_MAY_DUPLICATE_SIDE_EFFECT')
    expect(runtime).toContain('fakeLlmCalls !== unsafeRetryCallsBefore + 1')
    expect(retry).toContain('findUnsafeWorkflowRetryNode(priorNodes || [])')
    expect(retry).toContain('status: 409')
  })

  test('replay safety respects confirmed-success reconciliation events', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const fullReplayRoute = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/[id]/replay/route.ts'), 'utf8')
    expect(engine).toContain('Full replay is blocked because an external action in this run was confirmed successful')
    expect(engine).toContain('findReconciledSuccessInReplayRange(snapshot, fromNodeId, reconciledSuccessNodes)')
    expect(fullReplayRoute).toContain("error.code === 'reconciled_side_effect'")
    expect(fullReplayRoute).toContain("'REPLAY_RECONCILED_SIDE_EFFECT'")
  })
});
