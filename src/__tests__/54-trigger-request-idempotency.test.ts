import { beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { IdempotencyConflictError, startExecution } from '@/services/execution-engine'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

const rowsByTable: Record<string, FakeRow[]> = {}
const definition = { nodes: [{ id: 'start', type: 'manual_trigger', data: {} }], edges: [] }

function resetFixtures() {
  for (const key of Object.keys(rowsByTable)) delete rowsByTable[key]
  rowsByTable[TABLES.workflows] = [{
    id: 'wf-idempotency', project_id: 'project-idempotency', is_active: true, is_valid: true,
    definition, version: 1,
  }]
  rowsByTable[TABLES.organizations] = [{ id: 'org-idempotency', settings: {} }]
  rowsByTable[TABLES.projects] = [{ id: 'project-idempotency', org_id: 'org-idempotency' }]
  rowsByTable[TABLES.executions] = []
  ;(supabaseAdmin as unknown as { from: (table: string) => unknown }).from = createFakeSupabaseFrom(rowsByTable) as never
}

const baseRequest = {
  workflowId: 'wf-idempotency',
  projectId: 'project-idempotency',
  triggeredBy: 'manual',
  triggerData: { orderId: 'order-123', customerId: 'customer-9' },
  workflowDefinition: definition as never,
  background: false,
  triggerIdempotencyKey: 'client-request-123',
}

describe('API trigger request idempotency', () => {
  beforeEach(resetFixtures)

  test('concurrent/repeated API retries converge on the same durable execution', async () => {
    const first = await startExecution(baseRequest)
    const second = await startExecution(baseRequest)
    expect(second).toBe(first)
    expect(rowsByTable[TABLES.executions]).toHaveLength(1)
    expect(rowsByTable[TABLES.executions][0].trigger_request_hash).toMatch(/^[a-f0-9]{64}$/)
  })

  test('canonicalizes object key order for logically identical retries', async () => {
    const first = await startExecution(baseRequest)
    const second = await startExecution({ ...baseRequest, triggerData: { customerId: 'customer-9', orderId: 'order-123' } })
    expect(second).toBe(first)
    expect(rowsByTable[TABLES.executions]).toHaveLength(1)
  })

  test('rejects reusing an idempotency key for a different payload', async () => {
    await startExecution(baseRequest)
    await expect(startExecution({ ...baseRequest, triggerData: { orderId: 'order-456' } }))
      .rejects.toBeInstanceOf(IdempotencyConflictError)
    expect(rowsByTable[TABLES.executions]).toHaveLength(1)
  })

  test('requests without an idempotency key remain independent events', async () => {
    const { triggerIdempotencyKey: _key, ...withoutKey } = baseRequest
    const first = await startExecution(withoutKey)
    const second = await startExecution(withoutKey)
    expect(second).not.toBe(first)
    expect(rowsByTable[TABLES.executions]).toHaveLength(2)
  })
})
