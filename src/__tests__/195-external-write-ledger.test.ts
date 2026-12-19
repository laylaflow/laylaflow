// Exactly-once app writes: the key, the service (fail-closed claim, never-throwing finish), the executor hook,
// and migration 0238's shape.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { supabaseAdmin } from '@/lib/db'
import { encryptCredential } from '@/services/credential-vault'
import { createIntegrationActionExecutor } from '@/services/node-executors/integration-action'
import { claimExternalWrite, externalWriteKey, finishExternalWrite, MAX_STORED_RESULT_BYTES, type ExternalWriteClaim } from '@/services/external-write-ledger'
import type { NodeExecutorInput } from '@/services/node-executors/types'
import { createFakeDb, type Row, type Tables } from './session-route-fixture'

const tables: Tables = {}
const fake = createFakeDb(tables, { rpc: () => undefined })
const original = { from: (supabaseAdmin as unknown as Record<string, unknown>).from, rpc: (supabaseAdmin as unknown as Record<string, unknown>).rpc }
beforeAll(() => { ;(supabaseAdmin as unknown as Record<string, unknown>).from = fake.from })
afterAll(() => {
  ;(supabaseAdmin as unknown as Record<string, unknown>).from = original.from
  ;(supabaseAdmin as unknown as Record<string, unknown>).rpc = original.rpc
})
beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k]
  tables.credentials = [{ id: 'cred-1', integration_id: 'linear', auth_type: 'api_key', project_id: 'p1', is_valid: true, projects: { org_id: 'org-a' }, encrypted_data: encryptCredential({ api_key: 'lin_test' }) } as Row]
})

const input = (extra: Partial<NodeExecutorInput> = {}, data: Record<string, unknown> = { team_id: 't1', title: 'Bug' }, operation = 'create_issue'): NodeExecutorInput => ({
  node: { id: 'n1', type: 'integration_action', data: { label: 'x', integration: 'linear', operation, credentialId: 'cred-1', input: data } },
  context: {}, orgId: 'org-a', projectId: 'p1', executionId: 'run-1', nodeExecutionId: 'node-exec-1', ...extra,
})

// In-memory ledger with the same state machine as the SQL function.
function memoryLedger() {
  const rows = new Map<string, { status: 'in_flight' | 'done' | 'failed'; result: Record<string, unknown> | null; claimToken: string | null }>()
  let generation = 0
  const token = () => `00000000-0000-4000-8000-${String(++generation).padStart(12, '0')}`
  const id = (r: { executionId: string; nodeId: string; writeKey: string }) => `${r.executionId}|${r.nodeId}|${r.writeKey}`
  return {
    rows,
    claimWrite: (async (ref: { executionId: string; nodeId: string; writeKey: string }): Promise<ExternalWriteClaim> => {
      const row = rows.get(id(ref))
      if (!row) { const claimToken = token(); rows.set(id(ref), { status: 'in_flight', result: null, claimToken }); return { state: 'claimed', claimToken } }
      if (row.status === 'failed') { row.status = 'in_flight'; row.claimToken = token(); return { state: 'claimed', claimToken: row.claimToken } }
      if (row.status === 'done') return { state: 'done', result: row.result }
      return { state: 'in_flight' }
    }) as never,
    finishWrite: (async (ref: { executionId: string; nodeId: string; writeKey: string; claimToken: string }, outcome: { status: 'done' | 'failed'; result?: Record<string, unknown> }) => {
      const row = rows.get(id(ref))
      if (row?.status === 'in_flight' && row.claimToken === ref.claimToken) { row.status = outcome.status; row.result = outcome.status === 'done' ? outcome.result ?? null : null; row.claimToken = null }
    }) as never,
  }
}

describe('externalWriteKey', () => {
  const base = { integration: 'linear', operation: 'create_issue', credentialId: 'c1', input: { a: 1, b: { y: 2, x: 1 } } }
  test('is stable across property order and separates different writes', () => {
    expect(externalWriteKey(base)).toBe(externalWriteKey({ ...base, input: { b: { x: 1, y: 2 }, a: 1 } }))
    expect(externalWriteKey(base)).toMatch(/^[0-9a-f]{64}$/)
    expect(externalWriteKey(base)).not.toBe(externalWriteKey({ ...base, input: { a: 2, b: { y: 2, x: 1 } } }))
    expect(externalWriteKey(base)).not.toBe(externalWriteKey({ ...base, operation: 'update_issue' }))
    expect(externalWriteKey(base)).not.toBe(externalWriteKey({ ...base, credentialId: 'c2' }))
    expect(externalWriteKey(base)).not.toBe(externalWriteKey({ ...base, loopIndex: 0 }))
    expect(externalWriteKey({ ...base, loopIndex: 0 })).not.toBe(externalWriteKey({ ...base, loopIndex: 1 }))
  })
})

describe('executor hook', () => {
  test('a write is sent once; a replay of the same step returns the recorded result without calling the app', async () => {
    const ledger = memoryLedger()
    let calls = 0
    const exec = createIntegrationActionExecutor({ run: (async () => { calls += 1; return { data: { id: 'ISS-1' }, error: null } }) as never, ...ledger })
    const first = await exec.execute(input())
    expect(first.error).toBeUndefined()
    expect(first.output.id).toBe('ISS-1')
    const second = await exec.execute(input())
    expect(calls).toBe(1)
    expect(second.error).toBeUndefined()
    expect(second.output).toMatchObject({ id: 'ISS-1', externalWrite: { alreadySent: true, resultStored: true } })
  })

  test('a different payload, execution or loop position is a different write', async () => {
    const ledger = memoryLedger()
    let calls = 0
    const exec = createIntegrationActionExecutor({ run: (async () => { calls += 1; return { data: { n: calls }, error: null } }) as never, ...ledger })
    await exec.execute(input())
    await exec.execute(input({}, { team_id: 't1', title: 'Other' }))
    await exec.execute(input({ executionId: 'run-2' }))
    await exec.execute(input({ context: { index: 0 } }))
    await exec.execute(input({ context: { index: 1 } }))
    expect(calls).toBe(5)
  })

  test('a crash mid-call leaves the write open, and the recovered run stops instead of sending again', async () => {
    const ledger = memoryLedger()
    let calls = 0
    // The first attempt "crashes": the claim is made, the call starts, and no outcome is ever recorded.
    const crashing = createIntegrationActionExecutor({ run: (async () => { calls += 1; return await new Promise(() => {}) }) as never, ...ledger })
    void crashing.execute(input())
    await new Promise(r => setTimeout(r, 20))
    const recovered = createIntegrationActionExecutor({ run: (async () => { calls += 1; return { data: { id: 'DUP' }, error: null } }) as never, ...ledger })
    const result = await recovered.execute(input())
    expect(calls).toBe(1)
    expect(result.error?.code).toBe('EXTERNAL_WRITE_OUTCOME_UNKNOWN')
    expect(result.error?.retryable).toBe(false)
  })

  test('an answered provider error may be retried, but a thrown write stays outcome-unknown', async () => {
    const ledger = memoryLedger()
    let mode: 'error' | 'throw' | 'ok' = 'error'
    let calls = 0
    const exec = createIntegrationActionExecutor({ run: (async () => {
      calls += 1
      if (mode === 'throw') throw new Error('socket closed')
      return mode === 'error' ? { data: null, error: 'rate limited', code: 'RATE', retryable: true } : { data: { id: 'ISS-9' }, error: null }
    }) as never, ...ledger })
    const failed = await exec.execute(input())
    expect(failed.error?.code).toBe('RATE')
    expect(failed.error?.retryable).toBe(false) // writes are never auto-retried
    mode = 'throw'
    const ambiguous = await exec.execute(input())
    expect(ambiguous.error?.code).toBe('EXTERNAL_WRITE_OUTCOME_UNKNOWN')
    expect(ambiguous.error?.retryable).toBe(false)
    mode = 'ok'
    const recovered = await exec.execute(input())
    expect(recovered.error?.code).toBe('EXTERNAL_WRITE_OUTCOME_UNKNOWN')
    expect(recovered.error?.retryable).toBe(false)
    expect(calls).toBe(2)
  })

  test('a provider-reported unknown outcome stays fenced across recovery', async () => {
    const ledger = memoryLedger()
    let calls = 0
    const uncertain = createIntegrationActionExecutor({
      run: (async () => {
        calls += 1
        return { data: null, error: 'The provider response was lost', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false }
      }) as never,
      ...ledger,
    })
    const first = await uncertain.execute(input())
    expect(first.error?.code).toBe('PROVIDER_OUTCOME_UNKNOWN')
    expect(first.error?.retryable).toBe(false)

    const recovered = createIntegrationActionExecutor({
      run: (async () => {
        calls += 1
        return { data: { id: 'DUPLICATE' }, error: null }
      }) as never,
      ...ledger,
    })
    const second = await recovered.execute(input())
    expect(second.error?.code).toBe('EXTERNAL_WRITE_OUTCOME_UNKNOWN')
    expect(second.error?.retryable).toBe(false)
    expect(calls).toBe(1)
  })

  test('an unreachable ledger blocks the write', async () => {
    let calls = 0
    const exec = createIntegrationActionExecutor({
      run: (async () => { calls += 1; return { data: {}, error: null } }) as never,
      claimWrite: (async () => { throw new Error('The write guard could not verify this change, so it was not sent.') }) as never,
      finishWrite: (async () => {}) as never,
    })
    const result = await exec.execute(input())
    expect(calls).toBe(0)
    expect(result.error?.code).toBe('EXTERNAL_WRITE_GUARD_UNAVAILABLE')
  })

  test('read-only operations remain available without an execution id', async () => {
    let claims = 0
    const ledger = { claimWrite: (async () => { claims += 1; return { state: 'claimed' } }) as never, finishWrite: (async () => {}) as never }
    let calls = 0
    const exec = createIntegrationActionExecutor({ run: (async () => { calls += 1; return { data: { teams: [] }, error: null } }) as never, ...ledger })
    await exec.execute(input({}, {}, 'list_teams'))
    await exec.execute(input({ executionId: undefined }, {}, 'list_teams'))
    expect(claims).toBe(0)
    expect(calls).toBe(2)
  })

  test('external writes fail closed when the execution id is missing', async () => {
    let calls = 0
    const ledger = { claimWrite: (async () => { throw new Error('must not claim') }) as never, finishWrite: (async () => {}) as never }
    const exec = createIntegrationActionExecutor({ run: (async () => { calls += 1; return { data: { id: 'x' }, error: null } }) as never, ...ledger })
    const result = await exec.execute(input({ executionId: undefined }))
    expect(calls).toBe(0)
    expect(result.error?.code).toBe('EXTERNAL_WRITE_EXECUTION_ID_REQUIRED')
    expect(result.error?.retryable).toBe(false)
  })

  test('external writes fail closed when node execution identity is missing', async () => {
    let calls = 0
    const ledger = { claimWrite: (async () => { throw new Error('must not claim') }) as never, finishWrite: (async () => {}) as never }
    const exec = createIntegrationActionExecutor({ run: (async () => { calls += 1; return { data: { id: 'x' }, error: null } }) as never, ...ledger })
    const result = await exec.execute(input({ nodeExecutionId: undefined }))
    expect(calls).toBe(0)
    expect(result.error?.code).toBe('EXTERNAL_WRITE_NODE_EXECUTION_ID_REQUIRED')
  })

  test('external writes fail closed when ledger dependencies are missing', async () => {
    let calls = 0
    const exec = createIntegrationActionExecutor({ run: (async () => { calls += 1; return { data: { id: 'x' }, error: null } }) as never })
    const result = await exec.execute(input())
    expect(calls).toBe(0)
    expect(result.error?.code).toBe('EXTERNAL_WRITE_GUARD_UNAVAILABLE')
    expect(result.error?.retryable).toBe(false)
  })
})

describe('ledger service', () => {
  afterEach(() => { ;(supabaseAdmin as unknown as Record<string, unknown>).rpc = original.rpc })
  const stub = (impl: (name: string, args: Record<string, unknown>) => unknown) => { ;(supabaseAdmin as unknown as Record<string, unknown>).rpc = async (name: string, args: Record<string, unknown>) => impl(name, args) }
  const ref = { executionId: 'e', nodeId: 'n', nodeExecutionId: 'ne', writeKey: 'k', operation: 'op' }
  const attemptRef = { ...ref, claimToken: '00000000-0000-4000-8000-000000000001' }

  test('claim maps states and sends the exact node execution ID', async () => {
    let claimArgs: Record<string, unknown> | undefined
    stub((_name, args) => { claimArgs = args; return { data: { state: 'claimed', claim_token: '00000000-0000-4000-8000-000000000001' }, error: null } })
    expect(await claimExternalWrite(ref)).toEqual({ state: 'claimed', claimToken: '00000000-0000-4000-8000-000000000001' })
    expect(claimArgs?.p_node_execution_id).toBe('ne')

    stub(() => ({ data: { state: 'claimed', claim_token: '00000000-0000-4000-8000-000000000002' }, error: null }))
    expect(await claimExternalWrite(ref)).toEqual({ state: 'claimed', claimToken: '00000000-0000-4000-8000-000000000002' })
    stub(() => ({ data: { state: 'claimed' }, error: null }))
    await expect(claimExternalWrite(ref)).rejects.toThrow('attempt identity')
    stub(() => ({ data: { state: 'in_flight' }, error: null }))
    expect(await claimExternalWrite(ref)).toEqual({ state: 'in_flight' })
    stub(() => ({ data: { state: 'done', result: { id: 1 } }, error: null }))
    expect(await claimExternalWrite(ref)).toEqual({ state: 'done', result: { id: 1 } })
    stub(() => ({ data: { state: 'done', result: [1] }, error: null }))
    expect(await claimExternalWrite(ref)).toEqual({ state: 'done', result: null })
    stub(() => ({ data: null, error: { message: 'db down' } }))
    await expect(claimExternalWrite(ref)).rejects.toThrow('not sent')
    stub(() => ({ data: { state: 'weird' }, error: null }))
    await expect(claimExternalWrite(ref)).rejects.toThrow('not sent')
    stub(() => ({ data: 'claimed', error: null }))
    await expect(claimExternalWrite(ref)).rejects.toThrow('not sent')
  })

  test('finish records a redacted result, drops oversized ones, and never throws', async () => {
    let sent: Record<string, unknown> | undefined
    stub((_n, args) => { sent = args; return { data: true, error: null } })
    await finishExternalWrite(attemptRef, { status: 'done', result: { id: 'ch_1', access_token: 'secret-token-value' } })
    expect(sent?.p_status).toBe('done')
    expect(sent?.p_claim_token).toBe(attemptRef.claimToken)
    expect(JSON.stringify(sent?.p_result)).toContain('ch_1')
    expect(JSON.stringify(sent?.p_result)).not.toContain('secret-token-value')
    await finishExternalWrite(attemptRef, { status: 'done', result: { blob: 'x'.repeat(MAX_STORED_RESULT_BYTES + 10) } })
    expect(sent?.p_result).toBeNull()
    await finishExternalWrite(attemptRef, { status: 'failed', errorCode: 'RATE' })
    expect(sent).toMatchObject({ p_status: 'failed', p_result: null, p_error_code: 'RATE' })
    stub(() => ({ data: null, error: { message: 'down' } }))
    await finishExternalWrite(attemptRef, { status: 'failed' })
    stub(() => { throw new Error('network') })
    await finishExternalWrite(attemptRef, { status: 'done', result: {} })
  })
})

describe('migration 0239 reconciliation binding', () => {
  const sql = fs.readFileSync('supabase/migrations/0249_external_write_reconciliation.sql', 'utf8')
  test('reconciliation updates only ledger rows for the exact node execution', () => {
    expect(sql).toContain('add column if not exists node_execution_id text')
    expect(sql).toContain('where execution_id=p_execution_id and node_execution_id=p_node_execution_id and status=\'in_flight\'')
    expect(sql).toContain('set status=\'done\',result=null,error_code=\'OPERATOR_CONFIRMED_SUCCEEDED\'')
    expect(sql).toContain('set status=\'failed\',result=null,error_code=\'OPERATOR_CONFIRMED_NOT_PERFORMED\'')
    expect(sql).toContain('ledger_rows_updated')
  })
})

describe('external write attempt fencing migration', () => {
  const baseSql = fs.readFileSync('supabase/migrations/0238_external_write_ledger.sql', 'utf8')
  const sql = fs.readFileSync('supabase/migrations/20261219130000_external_write_attempt_fencing.sql', 'utf8')
  test('is service-role only with a unique claim key and guarded finish', () => {
    expect(baseSql).toContain('unique (execution_id, node_id, write_key)')
    expect(baseSql).toContain('enable row level security')
    expect(baseSql).toContain('revoke all on public.external_write_ledger from public, anon, authenticated')
    expect(sql.match(/auth\.role\(\), ''\) <> 'service_role'/g)?.length).toBe(2)
    expect(sql).toContain("and status='in_flight'")
    expect(sql).toContain('grant execute on function public.claim_external_write(text,text,text,text,text) to service_role')
    expect(sql).toContain('claim_token uuid')
    expect(sql).toContain('p_claim_token uuid')
    expect(sql).toContain("and status='in_flight' and claim_token=p_claim_token")
    expect(sql).toContain('new.claim_token := null')
  })
})
