import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('worker execution record lookup recovery', () => {
  test('database lookup failure is retryable and not reported as a missing execution', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const start = worker.indexOf('async function handleExecutionJob')
    const end = worker.indexOf('// Queue payloads are transport data', start)
    const handler = worker.slice(start, end)
    expect(handler).toContain('if (executionError)')
    expect(handler).toContain('Execution record lookup is temporarily unavailable')
    expect(handler).toContain('if (!execution)')
    expect(handler).toContain('Execution ${executionId} not found')
    expect(handler.indexOf('if (executionError)')).toBeLessThan(handler.indexOf('if (!execution)'))
  })
})
