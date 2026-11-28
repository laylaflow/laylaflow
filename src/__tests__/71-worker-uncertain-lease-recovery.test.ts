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


  test('encrypted legacy child links are repaired before parent lease reconciliation', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const repairStart = worker.indexOf('async function repairEncryptedSubworkflowParentLinks')
    const repairEnd = worker.indexOf('async function markExecutionFailed', repairStart)
    const repair = worker.slice(repairStart, repairEnd)
    const claimAt = worker.indexOf("rpc('claim_execution'")
    const repairCallAt = worker.indexOf('repairEncryptedSubworkflowParentLinks(String(execution.project_id))')
    const reconcileAt = worker.indexOf("rpc('reconcile_stale_execution'")

    expect(repairStart).toBeGreaterThan(-1)
    expect(repairEnd).toBeGreaterThan(repairStart)
    expect(repair).toContain("decodeSensitiveField('executions', 'trigger_data'")
    expect(repair).toContain("eq('project_id', projectId)")
    expect(repair).toContain('parentExecutionId')
    expect(repair).toContain('parentNodeId')
    expect(repair).toContain("eq('parent_execution_id', parentId)")
    expect(repair).toContain("eq('parent_node_id', parentNodeId)")
    expect(repair).toContain(".gt('id', lastId)")
    expect(repair).toContain('if (row.parent_execution_id && row.parent_execution_id !== parentId) continue')
    expect(repair).toContain('if (row.parent_node_id && row.parent_node_id !== parentNodeId) continue')
    expect(claimAt).toBeGreaterThan(-1)
    expect(repairCallAt).toBeGreaterThan(claimAt)
    expect(reconcileAt).toBeGreaterThan(repairCallAt)
    expect(worker).toContain("eq('node_type', 'sub_workflow')")
  })
