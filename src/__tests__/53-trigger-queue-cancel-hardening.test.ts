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

  test('webhook dedupe derives provider replay keys from authenticated material only', () => {
    const source = read('src/services/webhook-handler.ts')
    expect(source).toContain('verifiedSignature')
    expect(source).toContain('payloadRecord?.event_id')
    expect(source).toContain("signatureType === 'telegram'")
    expect(source).toContain("signatureType === 'stripe'")
    expect(source).toContain('X-GitHub-Delivery')
    expect(source).toContain('X-Shopify-Webhook-Id')
    expect(source).not.toContain("headers.get('idempotency-key')")
    // GitHub and Shopify transport ids may be stored as untrusted diagnostics, but only after the delivery
    // is reserved from authenticated material; they never feed the reservation key.
    const reservedAt = source.indexOf('deliveryReserved && idempotencyKey')
    expect(reservedAt).toBeGreaterThan(0)
    for (const unsignedHeader of ["headers.get('x-github-delivery')", "headers.get('x-shopify-webhook-id')"]) {
      expect(source.slice(0, reservedAt)).not.toContain(unsignedHeader)
    }
  })

  test('GitHub and Shopify event allowlists never trust unsigned provider headers', () => {
    const source = read('src/services/webhook-handler.ts')
    expect(source).toContain("signatureType !== 'github' && signatureType !== 'shopify'")
    expect(source).toContain('These managed providers enforce selected events')
    const ui = read('src/components/webhooks/webhooks-page.tsx')
    expect(ui).toContain('neither header is covered by the body HMAC')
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
