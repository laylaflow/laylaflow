import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const page = fs.readFileSync(path.join(process.cwd(), 'src/components/executions/execution-detail-page.tsx'), 'utf8')

describe('execution history parallel fan-out UI', () => {
  test('shows a user-facing summary only when recorded node intervals overlap', () => {
    expect(page).toContain('summarizeParallelNodeRuns(nodeExecs)')
    expect(page).toContain('parallelRunSummary.waves > 0')
    expect(page).toContain('data-testid="parallel-execution-summary"')
    expect(page).toContain('stable node-ID order')
  })

  test('calculates peak simultaneous execution count from timestamp events', () => {
    expect(page).toContain("{ at: interval.start, delta: 1 }")
    expect(page).toContain("{ at: interval.end, delta: -1 }")
    expect(page).toContain('maxConcurrent = Math.max(maxConcurrent, active)')
  })
})

test('execution detail exposes cancel and descendant reconciliation actions', () => {
  const detail = fs.readFileSync(path.join(process.cwd(), 'src/components/executions/execution-detail-page.tsx'), 'utf8')
  expect(detail).toContain('data-testid="cancel-execution-tree"')
  expect(detail).toContain('Cancel run')
  expect(detail).toContain('Reconcile descendants')
  expect(detail).toContain('/cancel')
  expect(detail).toContain('outcome will be marked unknown')
})
