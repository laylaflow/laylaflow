import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

describe('trigger and execution reliability hardening', () => {
  test('in-memory job identity is scoped to queue and job ID', () => {
    const source = read('src/services/queue-manager.ts')
    expect(source).toContain('const memoryJobKey = (queueName: string, jobId: string)')
    expect(source).toContain('memoryJobKey(queueName, id)')
    expect(source).toContain('memoryJobKey(queueName, jobId)')
    expect(source).toContain('jobRegistry.set(registryKey, job)')
  })

  test('webhook dedupe recognizes common stable provider delivery identifiers', () => {
    const source = read('src/services/webhook-handler.ts')
    for (const header of ['x-github-delivery', 'x-shopify-webhook-id', 'svix-id', 'webhook-id', 'x-event-id']) {
      expect(source).toContain(`'${header}'`)
    }
    expect(source).toContain('payloadRecord?.event_id')
    expect(source).toContain('Do not deduplicate on a payload hash')
  })

  test('cancellation is atomic — the lease is cleared by the cancel_execution_tree RPC, not by the engine', () => {
    // After commit c34cb1d + a783ad1, cancellation is performed by the
    // cancel_execution_tree Postgres RPC. The RPC atomically sets
    // status='cancelled', worker_lease_id=null and worker_heartbeat_at=null
    // for the entire tree in one transaction. The engine no longer
    // issues those updates itself; it just consumes the returned
    // cancelled-id list and aborts each worker. This source-contract
    // test pins the new architecture: the engine calls the RPC, and
    // the function surfaces RPC errors and empty results.
    const source = read('src/services/execution-engine.ts')
    const start = source.indexOf('export async function cancelExecution(')
    const end = source.indexOf('\ntype NodeExecutionResult', start)
    const cancel = source.slice(start, end)
    expect(cancel).toContain("rpc('cancel_execution_tree', {")
    expect(cancel).toContain('p_execution_id: executionId')
    // The atomic guarantee: any RPC error must be surfaced so the
    // caller can retry idempotently (a failed call leaves no partial
    // state because the RPC is transactional).
    expect(cancel).toContain('Atomic execution-tree cancellation failed')
    expect(cancel).toContain('Execution cancellation could not be completed; retry the operation')
    // An empty result is an error: the root must always be in the
    // returned cancelled tree.
    expect(cancel).toContain('Execution cancellation returned no execution tree')
  })
})
