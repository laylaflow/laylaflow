import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('execution creation lookup failure handling', () => {
  test('workflow database errors are distinct from a genuinely missing workflow', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    // The workflow lookup now lives at the top of startExecution (createExecution no longer exists).
    const start = engine.indexOf('export async function startExecution')
    const end = engine.indexOf('const gateFailure', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const create = engine.slice(start, end)
    expect(create).toContain('.maybeSingle()')
    expect(create).toContain('if (workflowLookupError)')
    expect(create).toContain('Workflow lookup is temporarily unavailable')
    expect(create).toContain("if (!workflow) throw new Error('Workflow not found for the requested project')")
    expect(create.indexOf('if (workflowLookupError)')).toBeLessThan(create.indexOf('if (!workflow)'))
  })

  test('concurrent replay retry lookup errors are not mistaken for absent retry records', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const start = engine.indexOf('if (insertError)')
    const end = engine.indexOf('const { error: workflowUpdateError', start)
    const create = engine.slice(start, end)
    expect(create).toContain('Failed to resolve concurrent replay retry:')
    expect(create).toContain('if (existingRetry?.id) return String(existingRetry.id)')
  })

  test('concurrent scheduled execution lookup errors are surfaced for safe retry', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const start = engine.indexOf('if (insertError)')
    const end = engine.indexOf('const { error: workflowUpdateError', start)
    const create = engine.slice(start, end)
    expect(create).toContain('Failed to resolve concurrent scheduled execution:')
    expect(create).toContain('if (existingScheduledRun?.id) return String(existingScheduledRun.id)')
  })
})
