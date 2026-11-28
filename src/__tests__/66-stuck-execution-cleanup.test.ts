import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('stuck execution terminal cleanup', () => {
  test('timeout transition atomically clears the worker lease and heartbeat', () => {
    const cleanup = fs.readFileSync(path.join(root, 'src/services/stuck-execution-cleanup.ts'), 'utf8')
    const updateAt = cleanup.indexOf(".update({\n        status: 'timeout'")
    expect(updateAt).toBeGreaterThan(-1)
    const updateEnd = cleanup.indexOf('})', updateAt)
    const update = cleanup.slice(updateAt, updateEnd)
    expect(update).toContain('worker_lease_id: null')
    expect(update).toContain('worker_heartbeat_at: null')
    expect(cleanup).toContain(".eq('status', 'running')")
    expect(cleanup).toContain('.lt(\'started_at\', cutoff)')
    expect(cleanup).toContain('worker_heartbeat_at.lt.')
  })

  test('workers are aborted only after the conditional timeout update succeeds', () => {
    // After commit a783ad1, cancellation is performed by cancelExecution
    // (which atomically cancels the whole tree via the
    // cancel_execution_tree RPC and aborts each cancelled worker).
    // The stuck-execution-cleanup loop therefore no longer calls
    // requestExecutionAbort directly; it calls cancelExecution, which
    // owns the abort. This source-contract test pins the new ordering:
    // the conditional UPDATE runs first, the returned timed-out ids
    // are extracted, and each one is then cancelled via cancelExecution.
    const cleanup = fs.readFileSync(path.join(root, 'src/services/stuck-execution-cleanup.ts'), 'utf8')
    const updateAt = cleanup.indexOf(".update({\n        status: 'timeout'")
    const selectedIdsAt = cleanup.indexOf(".select('id')", updateAt)
    const cancelAt = cleanup.indexOf('await cancelExecution(id)', selectedIdsAt)
    expect(updateAt).toBeGreaterThan(-1)
    expect(selectedIdsAt).toBeGreaterThan(updateAt)
    expect(cancelAt).toBeGreaterThan(selectedIdsAt)
    expect(cleanup).toContain('const timedOutIds = (timedOutExecutions || []).map')
    expect(cleanup).toContain('return { marked: timedOutIds.length }')
    expect(cleanup).toContain('if (ids.length === 0) return { marked: 0 }')
  })

  test('worker treats timeout as terminal before attempting to claim a queue job', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    expect(worker).toContain("['completed', 'failed', 'cancelled', 'timeout', 'waiting']")
  })
})
