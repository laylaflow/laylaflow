/**
 * Exactly-once guard and loop-index key for custom_connector writes.
 *
 * Confirms:
 *   - A write already recorded in this run returns the stored result and never sends.
 *   - A write whose earlier attempt has no recorded answer (in_flight) is refused.
 *   - If the ledger cannot verify the write, it is not sent.
 *   - A DELETE is guarded; a GET is not.
 *   - Each for_each item gets its own ledger key, so one item cannot block another.
 *   - An unpublished or missing connector is refused before any claim.
 *
 * The connector is supplied through the loader dependency, so no database is needed. Every case here
 * returns before any network request, so no provider is contacted.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { createCustomConnectorExecutor, type CustomConnectorRow } from '@/services/node-executors/integrations'
import type { GuardLedger } from '@/services/node-executors/guarded-provider-write'
import type { NodeExecutorInput } from '@/services/node-executors/types'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

type Claim = { state: 'claimed'; claimToken: string } | { state: 'done'; result: Record<string, unknown> | null } | { state: 'in_flight' }

function fakeLedger(claim: Claim | 'throw') {
  const writeKeys: string[] = []
  const finishes: Array<{ status: string; errorCode?: string }> = []
  const ledger = {
    claim: async (ref: { writeKey: string }) => {
      writeKeys.push(ref.writeKey)
      if (claim === 'throw') throw new Error('ledger unreachable')
      return claim
    },
    finish: async (_ref: unknown, outcome: { status: string; errorCode?: string }) => {
      finishes.push(outcome)
    },
  } as unknown as GuardLedger
  return { ledger, writeKeys, finishes }
}

function connector(overrides: Partial<CustomConnectorRow> = {}): CustomConnectorRow {
  return {
    id: 'c1',
    org_id: 'org-1',
    base_url: 'https://example.com',
    auth_type: 'none',
    status: 'published',
    operations: [
      { key: 'create', method: 'POST', path: '/orders' },
      { key: 'remove', method: 'DELETE', path: '/orders/1' },
      { key: 'read', method: 'GET', path: '/orders' },
    ],
    ...overrides,
  }
}

function nodeInput(operation: string, context: Record<string, unknown> = {}): NodeExecutorInput {
  return {
    node: { id: 'cc1', type: 'custom_connector', data: { connectorId: 'c1', operation, input: { sku: 'A' } } },
    context,
    executionId: 'exec-1',
    nodeExecutionId: 'node-exec-1',
    orgId: 'org-1',
  }
}

describe('custom_connector writes go through the exactly-once guard', () => {
  it('returns the stored result for a write already recorded in this run, without sending', async () => {
    const { ledger, finishes } = fakeLedger({ state: 'done', result: { status: 201 } })
    const executor = createCustomConnectorExecutor({ ledger, loadConnector: async () => connector() })
    const out = await executor.execute(nodeInput('create'))
    expect(out.output).toMatchObject({ status: 201, externalWrite: { alreadySent: true, resultStored: true } })
    expect(out.error).toBeUndefined()
    expect(finishes).toEqual([])
  })

  it('refuses a write whose earlier attempt never recorded an answer', async () => {
    const { ledger } = fakeLedger({ state: 'in_flight' })
    const executor = createCustomConnectorExecutor({ ledger, loadConnector: async () => connector() })
    const out = await executor.execute(nodeInput('create'))
    expect(out.error?.code).toBe('EXTERNAL_WRITE_OUTCOME_UNKNOWN')
    expect(out.error?.retryable).toBe(false)
  })

  it('keeps a redirected write in flight for reconciliation instead of reopening its claim', async () => {
    const { ledger, finishes } = fakeLedger({ state: 'claimed', claimToken: '00000000-0000-4000-8000-000000000001' })
    globalThis.fetch = (async () => new Response(null, { status: 307, headers: { location: 'https://93.184.216.34/orders' } })) as unknown as typeof fetch
    const executor = createCustomConnectorExecutor({
      ledger,
      loadConnector: async () => connector({ base_url: 'https://93.184.216.34' }),
    })
    const out = await executor.execute(nodeInput('create'))
    expect(out.error?.code).toBe('PROVIDER_OUTCOME_UNKNOWN')
    expect(out.error?.retryable).toBe(false)
    expect(finishes).toEqual([])
  })

  it('does not send when the ledger cannot verify the write', async () => {
    const { ledger } = fakeLedger('throw')
    const executor = createCustomConnectorExecutor({ ledger, loadConnector: async () => connector() })
    const out = await executor.execute(nodeInput('create'))
    expect(out.error?.code).toBe('EXTERNAL_WRITE_GUARD_UNAVAILABLE')
    expect(out.error?.retryable).toBe(false)
  })

  it('guards a DELETE', async () => {
    const { ledger, writeKeys } = fakeLedger({ state: 'done', result: { status: 204 } })
    const executor = createCustomConnectorExecutor({ ledger, loadConnector: async () => connector() })
    const out = await executor.execute(nodeInput('remove'))
    expect(out.output).toMatchObject({ status: 204, externalWrite: { alreadySent: true } })
    expect(writeKeys).toHaveLength(1)
  })

  it('does not guard a GET', async () => {
    // A loopback base URL is refused before any request is made, so this case cannot reach the network.
    const { ledger, writeKeys } = fakeLedger({ state: 'claimed', claimToken: '00000000-0000-4000-8000-000000000001' })
    const executor = createCustomConnectorExecutor({ ledger, loadConnector: async () => connector({ base_url: 'http://127.0.0.1' }) })
    await executor.execute(nodeInput('read')).catch(() => undefined)
    expect(writeKeys).toEqual([])
  })

  it('gives each for_each item its own ledger key', async () => {
    const { ledger, writeKeys } = fakeLedger({ state: 'done', result: {} })
    const executor = createCustomConnectorExecutor({ ledger, loadConnector: async () => connector() })
    await executor.execute(nodeInput('create', { index: 0 }))
    await executor.execute(nodeInput('create', { index: 1 }))
    expect(writeKeys).toHaveLength(2)
    expect(writeKeys[0]).not.toBe(writeKeys[1])
  })

  it('refuses an unpublished connector before any claim', async () => {
    const { ledger, writeKeys } = fakeLedger({ state: 'claimed', claimToken: '00000000-0000-4000-8000-000000000001' })
    const executor = createCustomConnectorExecutor({ ledger, loadConnector: async () => connector({ status: 'draft' }) })
    const out = await executor.execute(nodeInput('create'))
    expect(out.error?.code).toBe('CUSTOM_CONNECTOR_NOT_FOUND')
    expect(writeKeys).toEqual([])
  })

  it('refuses a missing connector before any claim', async () => {
    const { ledger, writeKeys } = fakeLedger({ state: 'claimed', claimToken: '00000000-0000-4000-8000-000000000001' })
    const executor = createCustomConnectorExecutor({ ledger, loadConnector: async () => null })
    const out = await executor.execute(nodeInput('create'))
    expect(out.error?.code).toBe('CUSTOM_CONNECTOR_NOT_FOUND')
    expect(writeKeys).toEqual([])
  })
})
