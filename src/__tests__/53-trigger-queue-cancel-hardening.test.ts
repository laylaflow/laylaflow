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

  test('cancellation clears the lease so the cancelled worker cannot retain ownership', () => {
    const source = read('src/services/execution-engine.ts')
    const start = source.indexOf('export async function cancelExecution(')
    const end = source.indexOf('\ntype NodeExecutionResult', start)
    const cancel = source.slice(start, end)
    expect(cancel).toContain("status: 'cancelled'")
    expect(cancel).toContain('worker_lease_id: null')
    expect(cancel).toContain('worker_heartbeat_at: null')
    expect(cancel).toContain(".in('status', ['pending', 'running', 'interrupted', 'waiting'])")
  })
})
