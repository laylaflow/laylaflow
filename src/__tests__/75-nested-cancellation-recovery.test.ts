import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('nested execution cancellation recovery', () => {
  test('child enumeration failure is surfaced after parent cancellation for idempotent retry', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const start = engine.indexOf('export async function cancelExecution')
    const end = engine.indexOf('\ntype NodeExecutionResult', start)
    const cancellation = engine.slice(start, end)
    const childError = cancellation.indexOf('if (childLookupError)')
    const thrown = cancellation.indexOf('Execution was cancelled, but nested child cancellation is temporarily incomplete', childError)
    const childLoop = cancellation.indexOf('for (const child of children || [])', childError)
    expect(childError).toBeGreaterThan(-1)
    expect(thrown).toBeGreaterThan(childError)
    expect(childLoop).toBeGreaterThan(thrown)
    expect(cancellation).toContain(".in('status', ['pending', 'running', 'interrupted', 'waiting', 'cancelled'])")
    expect(cancellation).toContain("existing.status !== 'cancelled'")
  })
})
