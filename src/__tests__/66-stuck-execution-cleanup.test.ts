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

  test('worker treats timeout as terminal before attempting to claim a queue job', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    expect(worker).toContain("['completed', 'failed', 'cancelled', 'timeout', 'waiting']")
  })
})
