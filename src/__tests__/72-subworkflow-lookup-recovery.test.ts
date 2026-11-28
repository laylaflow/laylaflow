import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('sub-workflow lookup recovery', () => {
  test('database lookup errors are retryable and distinct from missing workflows', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const start = engine.indexOf('async function executeSubWorkflow')
    const end = engine.indexOf('\nasync function ', start + 1)
    const subWorkflow = engine.slice(start, end)
    const lookup = subWorkflow.indexOf('.maybeSingle()')
    const errorBranch = subWorkflow.indexOf('if (childError)', lookup)
    const missingBranch = subWorkflow.indexOf('if (!childWorkflow)', errorBranch)
    expect(lookup).toBeGreaterThan(-1)
    expect(errorBranch).toBeGreaterThan(lookup)
    expect(missingBranch).toBeGreaterThan(errorBranch)
    expect(subWorkflow.slice(errorBranch, missingBranch)).toContain("code: 'SUBWORKFLOW_LOOKUP_UNAVAILABLE'")
    expect(subWorkflow.slice(errorBranch, missingBranch)).toContain('retryable: true')
    expect(subWorkflow.slice(missingBranch)).toContain("code: 'SUBWORKFLOW_NOT_FOUND', retryable: false")
  })
  test('child creation is idempotent across overlapping parent workers', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0047_trigger_request_idempotency.sql'), 'utf8')
    expect(engine).toContain("triggerIdempotencyKey: `subworkflow:${crypto.createHash('sha256').update(JSON.stringify([parentExecutionId, node.id])).digest('hex')}`")
    expect(engine).toContain("if (existingRequest.trigger_request_hash !== triggerRequestHash) throw new IdempotencyConflictError()")
    expect(engine).toContain("if (insertError.code === '23505' && triggerIdempotencyKey)")
    expect(migration).toContain('create unique index if not exists idx_executions_trigger_idempotency')
    expect(migration).toContain('on public.executions(workflow_id, trigger_idempotency_key)')
  })

})
