import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { ExecuteWorkflowSchema } from '@/lib/validations'

const root = process.cwd()

describe('bounded workflow execution timeout API', () => {
  test('accepts the supported timeout bounds and rejects values outside them', () => {
    expect(ExecuteWorkflowSchema.safeParse({ timeoutMs: 1000 }).success).toBe(true)
    expect(ExecuteWorkflowSchema.safeParse({ timeoutMs: 300000 }).success).toBe(true)
    expect(ExecuteWorkflowSchema.safeParse({ timeoutMs: 999 }).success).toBe(false)
    expect(ExecuteWorkflowSchema.safeParse({ timeoutMs: 300001 }).success).toBe(false)
    expect(ExecuteWorkflowSchema.safeParse({ timeoutMs: 1500.5 }).success).toBe(false)
  })

  test('passes the validated timeout through to the durable execution job', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/workflows/[id]/execute/route.ts'), 'utf8')
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const apiHandler = fs.readFileSync(path.join(root, 'src/lib/api-handler.ts'), 'utf8')
    const retry = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/[id]/retry/route.ts'), 'utf8')
    const executionDetails = fs.readFileSync(path.join(root, 'src/app/api/v1/executions/[id]/route.ts'), 'utf8')
    const migration = fs.readFileSync(path.join(root, 'supabase/migrations/0077_execution_timeout_snapshot.sql'), 'utf8')
    expect(migration).toContain('check (timeout_ms between 1000 and 300000)')
    expect(route).toContain('timeoutMs: parsed.data.timeoutMs')
    expect(engine).toContain('timeout_ms: executionTimeoutMs')
    expect(engine).toContain('timeoutMs: Number.isSafeInteger(Number(exec.timeout_ms))')
    expect(worker).toContain("typeof job.data.timeoutMs === 'number' ? job.data.timeoutMs : undefined")
    expect(worker).toContain('Number(execution.timeout_ms) : DEFAULT_EXECUTION_TIMEOUT_MS')
    expect(apiHandler).toContain('workflow_definition, timeout_ms, triggered_by')
    expect(retry).toContain('timeoutMs: typeof execution.timeout_ms')
    expect(executionDetails).toContain('timeout_ms: resource.timeout_ms')
  })
})
