import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('scheduled occurrence commit handling', () => {
  test('failed skip-state persistence is retried through the claim timeout path', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const start = worker.indexOf('async function runDueSchedules')
    const end = worker.indexOf('const PENDING_EXECUTION_RECOVERY_INTERVAL_MS', start)
    const scheduler = worker.slice(start, end)
    expect(scheduler).toContain('const { error: skippedScheduleUpdateError }')
    expect(scheduler).toContain('if (skippedScheduleUpdateError) throw skippedScheduleUpdateError')
    expect(scheduler).toContain('const { error: scheduleCommitError }')
    expect(scheduler).toContain('if (scheduleCommitError) throw scheduleCommitError')
    expect(scheduler).toContain('preserving occurrence for claim-timeout retry')
  })
})
