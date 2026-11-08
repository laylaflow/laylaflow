import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('execution worker uncertain lease recovery', () => {
  test('heartbeat uncertainty preserves durable execution state for reconciliation', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const jobStart = worker.indexOf('async function handleExecutionJob')
    const jobEnd = worker.indexOf('const SCHEDULE_SCAN_INTERVAL_MS', jobStart)
    const job = worker.slice(jobStart, jobEnd)
    const catchAt = job.indexOf('} catch (error)', job.indexOf('await runWorkflowExecution'))
    const heartbeatGuard = job.indexOf('if (heartbeatLost)', catchAt)
    const failUpdate = job.indexOf('await markExecutionFailed(executionId, message, WORKER_ID)', catchAt)
    const finallyAt = job.indexOf('} finally {', catchAt)
    expect(catchAt).toBeGreaterThan(-1)
    expect(heartbeatGuard).toBeGreaterThan(catchAt)
    expect(failUpdate).toBeGreaterThan(heartbeatGuard)
    expect(failUpdate).toBeLessThan(finallyAt)
    expect(job.slice(heartbeatGuard, failUpdate)).toContain('Preserving execution state after uncertain worker lease')
    expect(job.slice(heartbeatGuard, failUpdate)).toContain('reconcile durable node checkpoints')
  })

  test('ordinary execution errors still persist a guarded terminal failure', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const jobStart = worker.indexOf('async function handleExecutionJob')
    const jobEnd = worker.indexOf('const SCHEDULE_SCAN_INTERVAL_MS', jobStart)
    const job = worker.slice(jobStart, jobEnd)
    expect(job).toContain('else {\n      await markExecutionFailed(executionId, message, WORKER_ID)\n    }')
  })
})
