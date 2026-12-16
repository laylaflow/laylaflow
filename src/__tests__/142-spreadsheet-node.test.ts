import { claimingLedger } from './external-write-fixture'
import { describe, expect, it } from 'bun:test'
import {
  createSpreadsheetExecutor, headerNames, neutralizeFormula, normalizeAppendRows, parseSpreadsheetId, rowsToRecords,
  type SpreadsheetDeps,
} from '@/services/spreadsheet-node'
import { get, list as listNodeExecutors } from '@/services/node-executor-registry'
import { getNodeRuntimeSupport } from '@/lib/node-config'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { findUnsafeWorkflowRetryNode } from '@/services/execution-retry-policy'
import { runDoctorChecks } from '@/lib/workflow-doctor'
import type { WorkflowDefinition } from '@/lib/types'

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abc'

describe('parseSpreadsheetId', () => {
  it('accepts an id or a Google Sheets link', () => {
    expect(parseSpreadsheetId(ID)).toBe(ID)
    expect(parseSpreadsheetId(`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0`)).toBe(ID)
    expect(parseSpreadsheetId(`  https://docs.google.com/spreadsheets/d/${ID}  `)).toBe(ID)
  })
  it('rejects anything that could change the API path or host', () => {
    for (const bad of ['', '   ', 'short', `${ID}/../values`, `${ID}?x=1`, `https://evil.example/spreadsheets/d/${ID}/edit`, `http://docs.google.com/spreadsheets/d/${ID}`, 'a b c d e f g h i j k', undefined, 42, null]) {
      expect(parseSpreadsheetId(bad)).toBeNull()
    }
  })
})

describe('records from rows', () => {
  it('names columns, fills blanks and repeats, and pads short rows', () => {
    expect(headerNames([' Name ', '', 'Email', 'Name'])).toEqual(['Name', 'column_2', 'Email', 'Name_2'])
    const { headers, records } = rowsToRecords([['Name', 'Email'], ['Ana', 'ana@x.com'], ['Ben']], true)
    expect(headers).toEqual(['Name', 'Email'])
    expect(records).toEqual([{ Name: 'Ana', Email: 'ana@x.com' }, { Name: 'Ben', Email: '' }])
  })
  it('gives no records without a header row', () => {
    expect(rowsToRecords([['a', 'b']], false)).toEqual({ headers: [], records: [] })
  })
})

describe('formulas never reach the sheet', () => {
  it('turns text a sheet would run into plain text and keeps real numbers', () => {
    expect(neutralizeFormula('=IMPORTDATA("http://x")')).toBe(`'=IMPORTDATA("http://x")`)
    expect(neutralizeFormula('@SUM(A1)')).toBe(`'@SUM(A1)`)
    expect(neutralizeFormula('+cmd|calc')).toBe(`'+cmd|calc`)
    expect(neutralizeFormula('-HYPERLINK("x")')).toBe(`'-HYPERLINK("x")`)
    expect(neutralizeFormula('\t=1+1')).toBe(`'\t=1+1`)
    for (const safe of ['hello', '-5', '+12.5', '3,000', '-1e5', 'a=b', 'Ana']) expect(neutralizeFormula(safe)).toBe(safe)
  })
})

describe('normalizeAppendRows', () => {
  it('takes one row or several, as an array or JSON text', () => {
    expect(normalizeAppendRows(['Ana', 3, true])).toEqual({ rows: [['Ana', 3, true]] })
    expect(normalizeAppendRows([['a'], ['b']])).toEqual({ rows: [['a'], ['b']] })
    expect(normalizeAppendRows('["Ana","x"]')).toEqual({ rows: [['Ana', 'x']] })
  })
  it('fills gaps, writes objects as JSON and neutralizes formulas', () => {
    expect(normalizeAppendRows([null, undefined, { a: 1 }, '=1+1', Number.NaN])).toEqual({ rows: [['', '', '{"a":1}', "'=1+1", '']] })
  })
  it('refuses empty, malformed and oversized input', () => {
    for (const bad of [[], '', 'not json', {}, 5, [[]], null]) expect('error' in normalizeAppendRows(bad)).toBe(true)
    expect('error' in normalizeAppendRows(Array.from({ length: 1001 }, () => ['x']))).toBe(true)
    expect('error' in normalizeAppendRows(Array.from({ length: 201 }, () => 'x'))).toBe(true)
  })
})

type Call = { credentialId: string; operation: string; input: Record<string, unknown>; scope?: Record<string, unknown> }
function fake(result: { data?: unknown; error?: string; code?: string; retryable?: boolean }): { deps: SpreadsheetDeps; calls: Call[] } {
  const calls: Call[] = []
  return { calls, deps: { ledger: claimingLedger, run: async (credentialId, operation, input, _signal, scope) => { calls.push({ credentialId, operation, input, scope: scope as Record<string, unknown> }); return result as { data: unknown; error?: string; code?: string; retryable?: boolean } } } }
}
const run = (executor: ReturnType<typeof createSpreadsheetExecutor>, data: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  executor.execute({ node: { id: 's', type: 'spreadsheet', data }, context: {}, orgId: 'org1', projectId: 'p1', executionId: 'run-test', nodeExecutionId: 'node-run-test', ...extra })
const base = { credentialId: 'c1', spreadsheet: ID, range: 'Leads!A1:C100' }

describe('spreadsheet step', () => {
  it('reads rows and returns records keyed by the header, using the credential scope', async () => {
    const { deps, calls } = fake({ data: { rows: [['Name', 'Email'], ['Ana', 'a@x.com'], ['Ben', 'b@x.com']], range: 'Leads!A1:B3' } })
    const out = await run(createSpreadsheetExecutor(deps), { ...base, operation: 'read_rows' })
    expect(out.error).toBeUndefined()
    expect(out.output).toMatchObject({ headers: ['Name', 'Email'], count: 2, truncated: false, range: 'Leads!A1:B3' })
    expect((out.output.records as unknown[])[1]).toEqual({ Name: 'Ben', Email: 'b@x.com' })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ credentialId: 'c1', operation: 'read_rows', input: { spreadsheet_id: ID, range: 'Leads!A1:C100' }, scope: { projectId: 'p1', orgId: 'org1', integrationId: 'google_sheets', requireValid: true } })
  })

  it('reads from a pasted link and defaults to reading', async () => {
    const { deps, calls } = fake({ data: { rows: [] } })
    const out = await run(createSpreadsheetExecutor(deps), { ...base, spreadsheet: `https://docs.google.com/spreadsheets/d/${ID}/edit` })
    expect(out.error).toBeUndefined()
    expect(calls[0].input.spreadsheet_id).toBe(ID)
    expect(out.output).toMatchObject({ rows: [], records: [], count: 0 })
  })

  it('keeps at most maxRows data rows and says it truncated, without counting the header', async () => {
    const rows = [['n'], ...Array.from({ length: 10 }, (_, i) => [String(i)])]
    const { deps } = fake({ data: { rows } })
    const out = await run(createSpreadsheetExecutor(deps), { ...base, maxRows: 3 })
    expect(out.output.count).toBe(3)
    expect(out.output.truncated).toBe(true)
    expect((out.output.records as unknown[]).length).toBe(3)
    const all = await run(createSpreadsheetExecutor(fake({ data: { rows } }).deps), { ...base, maxRows: 99999 })
    expect(all.output.truncated).toBe(false)
  })

  it('without a header row returns rows only', async () => {
    const { deps } = fake({ data: { rows: [['a', 'b'], ['c', 'd']] } })
    const out = await run(createSpreadsheetExecutor(deps), { ...base, headerRow: false })
    expect(out.output).toMatchObject({ count: 2, records: [], headers: [] })
  })

  it('appends rows with formulas neutralized', async () => {
    const { deps, calls } = fake({ data: { updatedRange: 'Leads!A5:C5', updatedRows: 1 } })
    const out = await run(createSpreadsheetExecutor(deps), { ...base, operation: 'append_row', values: ['Ana', '=IMPORTDATA("x")', 7] })
    expect(out.error).toBeUndefined()
    expect(out.output).toEqual({ updatedRange: 'Leads!A5:C5', updatedRows: 1 })
    expect(calls[0]).toMatchObject({ operation: 'append_row', input: { spreadsheet_id: ID, range: 'Leads!A1:C100', values: [['Ana', `'=IMPORTDATA("x")`, 7]] } })
  })

  it('maps provider errors, keeping whether they are retryable', async () => {
    const out = await run(createSpreadsheetExecutor(fake({ error: 'Rate limited', code: 'HTTP_429', retryable: true }).deps), base)
    expect(out.error).toEqual({ message: 'Rate limited', code: 'HTTP_429', retryable: true })
    const hard = await run(createSpreadsheetExecutor(fake({ error: 'Credential scope or validity changed before execution', code: 'CREDENTIAL_SCOPE_CHANGED', retryable: false }).deps), base)
    expect(hard.error?.retryable).toBe(false)
    const plain = await run(createSpreadsheetExecutor(fake({ error: 'boom' }).deps), base)
    expect(plain.error).toMatchObject({ code: 'SPREADSHEET_PROVIDER_ERROR', retryable: false })
  })

  it('stops before any provider call when the setup is wrong', async () => {
    const { deps, calls } = fake({ data: {} })
    const executor = createSpreadsheetExecutor(deps)
    const cases: Array<[Record<string, unknown>, Record<string, unknown>, string]> = [
      [{ ...base, credentialId: '' }, {}, 'SPREADSHEET_CREDENTIAL_REQUIRED'],
      [{ ...base, spreadsheet: 'nope' }, {}, 'SPREADSHEET_CONFIG'],
      [{ ...base, range: '  ' }, {}, 'SPREADSHEET_CONFIG'],
      [{ ...base, operation: 'delete_rows' }, {}, 'SPREADSHEET_CONFIG'],
      [{ ...base, operation: 'append_row' }, {}, 'SPREADSHEET_CONFIG'],
      [{ ...base, operation: 'append_row', values: [] }, {}, 'SPREADSHEET_CONFIG'],
      [base, { orgId: undefined }, 'SPREADSHEET_CONFIG'],
      [base, { projectId: undefined }, 'SPREADSHEET_CONFIG'],
    ]
    for (const [data, extra, code] of cases) {
      const out = await run(executor, data, extra)
      expect(out.error?.code).toBe(code)
      expect(out.error?.retryable).toBe(false)
    }
    expect(calls).toHaveLength(0)
  })
})

describe('spreadsheet step is part of the product', () => {
  it('is registered and supported by the runtime', () => {
    expect(get('spreadsheet')).toBeDefined()
    expect(listNodeExecutors().some(e => e.type === 'spreadsheet')).toBe(true)
    expect(getNodeRuntimeSupport('spreadsheet')).toBe('executor')
  })

  const def = (data: Record<string, unknown>): WorkflowDefinition => ({
    nodes: [
      { id: 't', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
      { id: 's', type: 'spreadsheet', position: { x: 200, y: 0 }, data: { label: 'Sheet', ...data } },
    ],
    edges: [{ id: 'e', source: 't', target: 's' }], variables: [],
  })

  it('the validator asks for the connection, spreadsheet, range and values', () => {
    const empty = validateWorkflowDAG(def({ operation: 'append_row', credentialId: '', spreadsheet: '', range: '', values: '' }))
    expect(empty.isValid).toBe(false)
    expect(JSON.stringify(empty)).toContain('Google Sheets connection')
    expect(JSON.stringify(empty)).toContain('spreadsheet id or link')
    expect(JSON.stringify(empty)).toContain('range')
    expect(JSON.stringify(empty)).toContain('row values')
    expect(validateWorkflowDAG(def({ operation: 'read_rows', ...base })).isValid).toBe(true)
    expect(validateWorkflowDAG(def({ operation: 'append_row', ...base, values: ['{{ t.trigger.x }}'] })).isValid).toBe(true)
    expect(validateWorkflowDAG(def({ operation: 'delete_rows', ...base })).isValid).toBe(false)
  })

  it('a finished read can be replayed on retry, a finished append cannot', () => {
    expect(findUnsafeWorkflowRetryNode([{ node_type: 'spreadsheet', status: 'success', input: { operation: 'read_rows' } }])).toBeUndefined()
    expect(findUnsafeWorkflowRetryNode([{ node_type: 'spreadsheet', status: 'success', input: {} }])).toBeUndefined()
    expect(findUnsafeWorkflowRetryNode([{ node_type: 'spreadsheet', status: 'success', input: { operation: 'append_row' } }])).toBeDefined()
  })

  it('the doctor warns about an append with no approval before it, not about a read', () => {
    const append = runDoctorChecks(def({ operation: 'append_row', ...base, values: ['x'] }))
    expect(append.some(f => f.id === 'missing-approval-s')).toBe(true)
    const read = runDoctorChecks(def({ operation: 'read_rows', ...base }))
    expect(read.some(f => f.id === 'missing-approval-s')).toBe(false)
  })
})
