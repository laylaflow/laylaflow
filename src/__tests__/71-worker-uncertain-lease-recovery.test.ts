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
    const finallyAt = job.indexOf('} finally {', catchAt)
    const catchBlock = job.slice(catchAt, finallyAt)
    expect(catchAt).toBeGreaterThan(-1)
    expect(catchBlock).toContain('Workflow engine interrupted; preserving state for checkpoint reconciliation')
    expect(catchBlock).toContain('reconcile_stale_execution')
    expect(catchBlock).toContain('heartbeatLost')
    expect(catchBlock).not.toContain('markExecutionFailed')
  })

  test('engine persistence interruptions are not converted into terminal worker failures', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const jobStart = worker.indexOf('async function handleExecutionJob')
    const jobEnd = worker.indexOf('const SCHEDULE_SCAN_INTERVAL_MS', jobStart)
    const job = worker.slice(jobStart, jobEnd)
    const runAt = job.indexOf('await runWorkflowExecution')
    const catchAt = job.indexOf('} catch (error)', runAt)
    const finallyAt = job.indexOf('} finally {', catchAt)
    const catchBlock = job.slice(catchAt, finallyAt)
    expect(runAt).toBeGreaterThan(-1)
    expect(catchAt).toBeGreaterThan(runAt)
    expect(catchBlock).not.toContain('await markExecutionFailed')
    expect(catchBlock).toContain('external provider has')
    expect(catchBlock).toContain('unknown-outcome')
    expect(job.slice(finallyAt)).toContain("rpc('release_execution_lease'")
  })
})
