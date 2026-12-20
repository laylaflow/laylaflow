/**
 * Exactly-once guard for provider steps (spreadsheet, GitHub, calendar, tickets).
 *
 * Confirms:
 *   - A write is claimed before the provider is called, and its outcome is recorded after.
 *   - A repeat of a write already sent in the run returns the recorded result and never calls the provider.
 *   - A write whose earlier attempt never recorded an answer is refused, not sent again.
 *   - A provider error is recorded as failed, so a later try may send it.
 *   - A call that throws leaves the ledger in_flight and returns an outcome-unknown error.
 *   - Reads are never guarded, and writes without an execution ID fail closed.
 *   - If the guard cannot verify the write, the provider is not called.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'

type Claim = { state: 'claimed'; claimToken: string } | { state: 'done'; result: Record<string, unknown> | null } | { state: 'in_flight' }
const ledger = {
  claimNext: null as Claim | null,
  claimThrows: false,
  claims: [] as Array<{ operation: string; nodeId: string; writeKey: string }>,
  finishes: [] as Array<{ status: string; errorCode?: string; result?: unknown }>,
}

// The ledger is injected through the executor's deps, so no module is mocked and other test files are unaffected.
const fakeLedger = {
  claim: async (ref: { nodeId: string; writeKey: string; operation: string }) => {
    ledger.claims.push({ operation: ref.operation, nodeId: ref.nodeId, writeKey: ref.writeKey })
    if (ledger.claimThrows) throw new Error('ledger down')
    return ledger.claimNext ?? { state: 'claimed' as const, claimToken: '00000000-0000-4000-8000-000000000001' }
  },
  finish: async (_ref: unknown, outcome: { status: string; errorCode?: string; result?: unknown }) => {
    ledger.finishes.push(outcome)
  },
}

const { createSpreadsheetExecutor } = await import('@/services/spreadsheet-node')
const { createZendeskExecutor } = await import('@/services/zendesk-node')

const ID = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms'
const sheetBase = { credentialId: 'c1', spreadsheet: ID, range: 'Leads!A1:C100' }

type Run = (...args: unknown[]) => Promise<unknown>
function sheetExecutor(run: Run) {
  return createSpreadsheetExecutor({ run: run as never, ledger: fakeLedger as never })
}
function sheetInput(data: Record<string, unknown>, executionId?: string) {
  return {
    node: { id: 'log', type: 'spreadsheet', data: { ...sheetBase, ...data } },
    context: {},
    orgId: 'org-1',
    projectId: 'proj-1',
    executionId,
    nodeExecutionId: executionId ? 'node-exec-1' : undefined,
  } as never
}
const appendData = { operation: 'append_row', values: ['Ada', 'ada@example.com'] }

beforeEach(() => {
  ledger.claimNext = null
  ledger.claimThrows = false
  ledger.claims = []
  ledger.finishes = []
})
afterEach(() => {
  ledger.claimNext = null
})

describe('spreadsheet append is exactly once', () => {
  it('claims before sending, then records the outcome', async () => {
    const calls: unknown[] = []
    const run: Run = async (...args) => { calls.push(args); return { data: { updatedRange: 'Leads!A2:B2', updatedRows: 1 } } }
    const out = await sheetExecutor(run).execute(sheetInput(appendData, 'exec-1'))
    expect(out.error).toBeUndefined()
    expect(ledger.claims).toHaveLength(1)
    expect(calls).toHaveLength(1)
    expect(ledger.finishes).toEqual([{ status: 'done', result: { updatedRange: 'Leads!A2:B2', updatedRows: 1 } }])
  })

  it('returns the recorded result for a repeat and never calls the provider', async () => {
    ledger.claimNext = { state: 'done', result: { updatedRange: 'Leads!A2:B2', updatedRows: 1 } }
    let called = false
    const run: Run = async () => { called = true; return { data: {} } }
    const out = await sheetExecutor(run).execute(sheetInput(appendData, 'exec-1'))
    expect(called).toBe(false)
    expect(out.output.externalWrite).toEqual({ alreadySent: true, resultStored: true })
    expect(out.output.updatedRows).toBe(1)
  })

  it('refuses a write whose earlier attempt never recorded an answer', async () => {
    ledger.claimNext = { state: 'in_flight' }
    let called = false
    const run: Run = async () => { called = true; return { data: {} } }
    const out = await sheetExecutor(run).execute(sheetInput(appendData, 'exec-1'))
    expect(called).toBe(false)
    expect(out.error?.code).toBe('EXTERNAL_WRITE_OUTCOME_UNKNOWN')
    expect(out.error?.retryable).toBe(false)
  })

  it('records a provider error as failed so a later try may send it', async () => {
    const run: Run = async () => ({ error: 'Quota exceeded', code: 'SHEETS_QUOTA' })
    const out = await sheetExecutor(run).execute(sheetInput(appendData, 'exec-1'))
    expect(out.error).toBeDefined()
    expect(ledger.finishes).toEqual([{ status: 'failed', errorCode: 'SHEETS_QUOTA' }])
  })

  it('keeps a thrown provider call in flight because the write may already have been applied', async () => {
    const run: Run = async () => { throw new Error('socket reset') }
    const out = await sheetExecutor(run).execute(sheetInput(appendData, 'exec-1'))
    expect(out.error?.code).toBe('EXTERNAL_WRITE_OUTCOME_UNKNOWN')
    expect(out.error?.retryable).toBe(false)
    expect(ledger.finishes).toEqual([])
  })

  it('refuses the write when the guard cannot verify it', async () => {
    ledger.claimThrows = true
    let called = false
    const run: Run = async () => { called = true; return { data: {} } }
    const out = await sheetExecutor(run).execute(sheetInput(appendData, 'exec-1'))
    expect(called).toBe(false)
    expect(out.error?.code).toBe('EXTERNAL_WRITE_GUARD_UNAVAILABLE')
  })

  it('never guards a read', async () => {
    const run: Run = async () => ({ data: { values: [], headers: [] } })
    await sheetExecutor(run).execute(sheetInput({ operation: 'read_rows' }, 'exec-1'))
    expect(ledger.claims).toHaveLength(0)
  })

  it('refuses a write without a node execution ID before calling the provider', async () => {
    let called = false
    const run: Run = async () => { called = true; return { data: {} } }
    const input = sheetInput(appendData, 'exec-1') as Record<string, unknown>
    const out = await sheetExecutor(run).execute({ ...input, nodeExecutionId: undefined } as never)
    expect(called).toBe(false)
    expect(ledger.claims).toHaveLength(0)
    expect(out.error?.code).toBe('EXTERNAL_WRITE_NODE_EXECUTION_ID_REQUIRED')
  })

  it('refuses a write without an execution ID before calling the provider', async () => {
    let called = false
    const run: Run = async () => { called = true; return { data: { updatedRange: 'A1', updatedRows: 1 } } }
    const out = await sheetExecutor(run).execute(sheetInput(appendData, undefined))
    expect(called).toBe(false)
    expect(ledger.claims).toHaveLength(0)
    expect(out.error?.code).toBe('EXTERNAL_WRITE_EXECUTION_ID_REQUIRED')
    expect(out.error?.retryable).toBe(false)
  })
})

describe('ticket replies are exactly once', () => {
  it('a repeated Zendesk reply returns the recorded result without a second send', async () => {
    ledger.claimNext = { state: 'done', result: { id: 77, status: 'open' } }
    let called = false
    const executor = createZendeskExecutor({ run: (async () => { called = true; return { data: {} } }) as never, ledger: fakeLedger as never })
    const out = await executor.execute({
      node: { id: 'reply', type: 'zendesk_ticket', data: { credentialId: 'c1', subdomain: 'acme', ticketId: '77', operation: 'reply', body: 'Thanks' } },
      context: {},
      orgId: 'org-1',
      projectId: 'proj-1',
      executionId: 'exec-1',
      nodeExecutionId: 'node-exec-1',
    } as never)
    expect(ledger.claims).toHaveLength(1)
    expect(called).toBe(false)
    expect(out.output.externalWrite).toEqual({ alreadySent: true, resultStored: true })
  })
})
