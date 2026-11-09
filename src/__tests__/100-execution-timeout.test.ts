import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { ExecuteWorkflowSchema } from '@/lib/validations'

const root = process.cwd()

describe('bounded workflow execution timeout API', () => {
  test('accepts the supported timeout bounds and rejects values outside them', () => {
    expect(ExecuteWorkflowSchema.safeParse({ timeoutMs: 1000 }).success).toBe(true)
    expect(ExecuteWorkflowSchema.safeParse({ timeoutMs: 900000 }).success).toBe(true)
    expect(ExecuteWorkflowSchema.safeParse({ timeoutMs: 999 }).success).toBe(false)
    expect(ExecuteWorkflowSchema.safeParse({ timeoutMs: 900001 }).success).toBe(false)
    expect(ExecuteWorkflowSchema.safeParse({ timeoutMs: 1500.5 }).success).toBe(false)
  })

  test('passes the validated timeout through to the durable execution job', () => {
    const route = fs.readFileSync(path.join(root, 'src/app/api/v1/workflows/[id]/execute/route.ts'), 'utf8')
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    expect(route).toContain('timeoutMs: parsed.data.timeoutMs')
    expect(worker).toContain("typeof job.data.timeoutMs === 'number' ? job.data.timeoutMs : undefined")
  })
})
