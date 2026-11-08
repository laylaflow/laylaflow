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
})
