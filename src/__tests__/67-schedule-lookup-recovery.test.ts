import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('scheduled workflow lookup recovery', () => {
  test('workflow lookup errors preserve the claimed occurrence for retry', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const scheduleStart = worker.indexOf('async function runDueSchedules')
    const scheduleEnd = worker.indexOf('const PENDING_EXECUTION_RECOVERY_INTERVAL_MS', scheduleStart)
    const schedule = worker.slice(scheduleStart, scheduleEnd)
    const workflowLookup = schedule.indexOf('error: workflowLookupError')
    const workflowGuard = schedule.indexOf('if (workflowLookupError) throw workflowLookupError')
    const nextOccurrence = schedule.indexOf('const next = nextCronOccurrence')
    expect(workflowLookup).toBeGreaterThan(-1)
    expect(workflowGuard).toBeGreaterThan(workflowLookup)
    expect(nextOccurrence).toBeGreaterThan(workflowGuard)
    expect(schedule).toContain('preserving occurrence for claim-timeout retry')
  })

  test('project ownership lookup errors are not treated as missing projects', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const scheduleStart = worker.indexOf('async function runDueSchedules')
    const scheduleEnd = worker.indexOf('const PENDING_EXECUTION_RECOVERY_INTERVAL_MS', scheduleStart)
    const schedule = worker.slice(scheduleStart, scheduleEnd)
    const projectLookup = schedule.indexOf('const projectResult = wf ? await')
    const projectGuard = schedule.indexOf('if (projectResult.error) throw projectResult.error')
    const nextOccurrence = schedule.indexOf('const next = nextCronOccurrence')
    expect(projectLookup).toBeGreaterThan(-1)
    expect(projectGuard).toBeGreaterThan(projectLookup)
    expect(nextOccurrence).toBeGreaterThan(projectGuard)
  })

  test('only a confirmed missing or inactive workflow advances its schedule', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const scheduleStart = worker.indexOf('async function runDueSchedules')
    const scheduleEnd = worker.indexOf('const PENDING_EXECUTION_RECOVERY_INTERVAL_MS', scheduleStart)
    const schedule = worker.slice(scheduleStart, scheduleEnd)
    // Draft / publish model: production serves the published snapshot, so
    // only inactivity (or a missing workflow/project) skips an occurrence —
    // the draft's validation state must not silence a live schedule.
    const skipCondition = schedule.indexOf('if (!wf || !project || !wf.is_active)')
    const advance = schedule.indexOf('next_run_at: next.toISOString()', skipCondition)
    const catchBlock = schedule.indexOf('} catch (scheduleError)', advance)
    expect(skipCondition).toBeGreaterThan(-1)
    expect(advance).toBeGreaterThan(skipCondition)
    expect(catchBlock).toBeGreaterThan(advance)
    expect(schedule.slice(catchBlock)).toContain('Do not advance next_run_at')
  })
})
