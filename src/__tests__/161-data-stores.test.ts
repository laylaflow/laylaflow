/**
 * Data stores — validators (pure) and the Data Store node executor against
 * an in-memory Supabase stand-in: get/set/list/delete/increment flows,
 * tenant scoping, missing stores, full stores, and non-numeric increments.
 */

import { afterAll, afterEach, describe, expect, it } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import {
  validateStoreName,
  validateRowKey,
  validateRowValue,
  DATA_STORE_MAX_VALUE_BYTES,
  DATA_STORE_MAX_ROWS,
} from '@/services/data-stores'
import { dataStoreExecutor } from '@/services/data-store-node'

type Row = Record<string, any>
const originalFrom = (supabaseAdmin as any).from
const originalRpc = (supabaseAdmin as any).rpc

afterEach(() => { ;(supabaseAdmin as any).from = originalFrom; ;(supabaseAdmin as any).rpc = originalRpc })
afterAll(() => { ;(supabaseAdmin as any).from = originalFrom; ;(supabaseAdmin as any).rpc = originalRpc })

describe('validators', () => {
  it('accepts readable names and trims them', () => {
    expect(validateStoreName('  processed-order-ids ')).toEqual({ ok: true, name: 'processed-order-ids' })
    expect(validateStoreName('Öffnungszeiten 2')).toEqual({ ok: true, name: 'Öffnungszeiten 2' })
  })

  it('rejects malformed names', () => {
    expect(validateStoreName('').ok).toBe(false)
    expect(validateStoreName(null)).toMatchObject({ ok: false })
    expect(validateStoreName('a'.repeat(121)).ok).toBe(false)
    expect(validateStoreName('bad;name').ok).toBe(false)
    expect(validateStoreName(';leading').ok).toBe(false)
  })

  it('bounds row keys', () => {
    expect(validateRowKey('cursor:1').ok).toBe(true)
    expect(validateRowKey('').ok).toBe(false)
    expect(validateRowKey('k'.repeat(201)).ok).toBe(false)
  })

  it('bounds row values by JSON size', () => {
    expect(validateRowValue({ a: 1 }).ok).toBe(true)
    expect(validateRowValue(null).ok).toBe(true)
    const oversized = 'x'.repeat(DATA_STORE_MAX_VALUE_BYTES)
    expect(validateRowValue({ oversized }).ok).toBe(false)
  })
})

// In-memory stand-in covering resolveStore / listStoreRows / upsertStoreRow /
// deleteStoreRows query shapes (eq, like, order, limit, upsert, delete).
const o1Org = (): Row => ({ id: 'o1', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null })
const o2Org = (): Row => ({ id: 'o2', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null })

function makeDb(tables: Record<string, Row[]>) {
  const db = (table: string) => {
    const filters: Array<(r: Row) => boolean> = []
    let likeFilter: { field: string; pattern: string } | null = null
    let patch: Row | null = null
    let selected: string[] | null = null
    let limitN: number | null = null
    let rangeFrom = 0
    let countMode = false
    let head = false
    let deleteMode = false
    const matched = () => {
      let hit = (tables[table] ?? []).filter(r => filters.every(f => f(r)))
      if (likeFilter) {
        const prefix = likeFilter.pattern.replace(/%$/, '')
        hit = hit.filter(r => String(r[likeFilter!.field]).startsWith(prefix))
      }
      if (rangeFrom > 0) hit = hit.slice(rangeFrom)
      if (limitN !== null) hit = hit.slice(0, limitN)
      return hit
    }
    const run = () => {
      const hit = matched()
      if (deleteMode) {
        // delete().select('id'): remove the matching rows, return what went.
        for (const r of hit) {
          const index = tables[table].indexOf(r)
          if (index >= 0) tables[table].splice(index, 1)
        }
        return { data: hit.map(r => ({ id: r.id })), error: null }
      }
      if (patch) {
        if (hit.length > 0) {
          for (const r of hit) Object.assign(r, patch)
          return { data: selected ? hit.map(r => Object.fromEntries(selected!.map(c => [c, r[c]]))) : hit, error: null }
        }
        const created: Row = { id: `dsr-${Math.random().toString(36).slice(2)}`, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...patch }
        ;(tables[table] ??= []).push(created)
        return { data: selected ? Object.fromEntries(selected.map(c => [c, created[c]])) : created, error: null }
      }
      if (head && countMode) return { data: null, error: null, count: hit.length }
      return { data: selected ? hit.map(r => Object.fromEntries(selected!.map(c => [c, r[c]]))) : hit, error: null, ...(countMode ? { count: hit.length } : {}) }
    }
    const b: any = {
      select(_c?: string, o?: { count?: string; head?: boolean }) {
        if (_c && _c !== '*' && _c !== 'id') selected = _c.split(',').map(c => c.trim())
        else if (_c === 'id') selected = ['id']
        if (o?.count) countMode = true
        if (o?.head) head = true
        return b
      },
      eq(f: string, v: unknown) { filters.push(r => String(r[f]) === String(v)); return b },
      in(f: string, v: unknown[]) { filters.push(r => v.includes(r[f])); return b },
      like(f: string, pattern: string) { likeFilter = { field: f, pattern }; return b },
      or(_expr: string) { return b }, // rows in these tests never expire
      lt(_f: string, _v: unknown) { return b },
      order(_f?: string, _o?: unknown) { return b },
      range(from: number, to: number) { rangeFrom = from; limitN = to - from + 1; return b },
      limit(n?: number) { limitN = typeof n === 'number' ? n : null; return b },
      update(p: Row) { patch = p; return b },
      insert(row: Row) { return b.upsert(row) },
      upsert(row: Row) { patch = row; return b },
      delete() { deleteMode = true; return b },
      maybeSingle() { const r = run(); const data = Array.isArray(r.data) ? (r.data[0] ?? null) : r.data; return Promise.resolve({ ...r, data }) },
      single() { return b.maybeSingle() },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
    }
    return b
  }
  db.tables = tables
  return db
}

function installDb(tables: Record<string, Row[]>) {
  // The quota check fails closed when the organization row is missing.
  ;(tables[TABLES.organizations] ??= [o1Org(), o2Org()])
  const mock = makeDb(tables)
  ;(supabaseAdmin as any).from = mock
  // Stand-in for the data_store_write / data_store_increment database functions (same rules as the SQL).
  ;(supabaseAdmin as any).rpc = async (name: string, args: Record<string, any>) => {
    const rows = (tables[TABLES.data_store_rows] ??= [])
    const existing = rows.find(r => r.store_id === args.p_store_id && r.key === args.p_key)
    const count = rows.filter(r => r.store_id === args.p_store_id).length
    if (name === 'data_store_write') {
      if (!existing && count >= args.p_max_rows) return { data: { ok: false, code: 'STORE_FULL' }, error: null }
      const stamp = new Date().toISOString()
      const row = existing ?? { id: `dsr-${Math.random().toString(36).slice(2)}`, store_id: args.p_store_id, key: args.p_key, created_at: stamp }
      Object.assign(row, { value: args.p_value, updated_at: stamp })
      if (!existing) rows.push(row)
      return { data: { ok: true, row: { id: row.id, store_id: row.store_id, key: row.key, value: row.value, created_at: row.created_at, updated_at: row.updated_at } }, error: null }
    }
    if (name === 'data_store_increment') {
      if (!existing && count >= args.p_max_rows) return { data: { ok: false, code: 'STORE_FULL' }, error: null }
      const current = existing ? existing.value : 0
      const previous = typeof current === 'number' ? current : Number(current)
      if (!Number.isFinite(previous)) return { data: { ok: false, code: 'NOT_A_NUMBER' }, error: null }
      const value = previous + args.p_amount
      if (existing) existing.value = value
      else rows.push({ id: `dsr-${Math.random().toString(36).slice(2)}`, store_id: args.p_store_id, key: args.p_key, value })
      return { data: { ok: true, previous, value }, error: null }
    }
    return { data: null, error: { message: 'unknown rpc' } }
  }
  return mock
}

function runNode(nodeData: Record<string, unknown>, orgId = 'o1') {
  return dataStoreExecutor.execute({
    node: { id: 'node-1', type: 'data_store', data: nodeData },
    context: {},
    orgId,
    projectId: 'p1',
    executionId: 'exec-1',
  })
}

describe('dataStoreExecutor', () => {
  it('fails closed without organization context', async () => {
    const result = await dataStoreExecutor.execute({ node: { id: 'n', type: 'data_store', data: { operation: 'get', storeName: 's', key: 'k' } }, context: {} })
    expect(result.error?.code).toBe('ORG_CONTEXT_REQUIRED')
  })

  it('requires a chosen operation', async () => {
    const result = await runNode({ storeName: 's' })
    expect(result.error?.code).toBe('OPERATION_REQUIRED')
  })

  it('fails when the store does not exist in this org', async () => {
    installDb({ [TABLES.data_stores]: [], [TABLES.data_store_rows]: [] })
    const result = await runNode({ operation: 'get', storeName: 'ghost', key: 'k' })
    expect(result.error?.code).toBe('STORE_NOT_FOUND')
  })

  it('never resolves another org\'s store by name', async () => {
    installDb({ [TABLES.data_stores]: [{ id: 'ds-1', org_id: 'o2', name: 'shared-name' }], [TABLES.data_store_rows]: [] })
    const result = await runNode({ operation: 'get', storeName: 'shared-name', key: 'k' })
    expect(result.error?.code).toBe('STORE_NOT_FOUND')
  })

  it('gets a value by key', async () => {
    installDb({
      [TABLES.data_stores]: [{ id: 'ds-1', org_id: 'o1', name: 'states' }],
      [TABLES.data_store_rows]: [{ id: 'dsr-1', store_id: 'ds-1', key: 'cursor', value: { lastId: 41 } }],
    })
    const result = await runNode({ operation: 'get', storeName: 'states', key: 'cursor' })
    expect(result.error).toBeUndefined()
    expect(result.output.found).toBe(true)
    expect(result.output.value).toEqual({ lastId: 41 })
  })

  it('reports a missing key as found:false, not an error', async () => {
    installDb({ [TABLES.data_stores]: [{ id: 'ds-1', org_id: 'o1', name: 'states' }], [TABLES.data_store_rows]: [] })
    const result = await runNode({ operation: 'get', storeName: 'states', key: 'nope' })
    expect(result.error).toBeUndefined()
    expect(result.output.found).toBe(false)
    expect(result.output.value).toBeNull()
  })

  it('sets a value by key', async () => {
    installDb({ [TABLES.data_stores]: [{ id: 'ds-1', org_id: 'o1', name: 'states' }], [TABLES.data_store_rows]: [] })
    const result = await runNode({ operation: 'set', storeName: 'states', key: 'cursor', value: { lastId: 42 } })
    expect(result.error).toBeUndefined()
    expect(result.output.value).toEqual({ lastId: 42 })
  })

  it('lists rows with a prefix and count', async () => {
    installDb({
      [TABLES.data_stores]: [{ id: 'ds-1', org_id: 'o1', name: 'states' }],
      [TABLES.data_store_rows]: [
        { id: 'r1', store_id: 'ds-1', key: 'cursor:a', value: 1 },
        { id: 'r2', store_id: 'ds-1', key: 'cursor:b', value: 2 },
        { id: 'r3', store_id: 'ds-1', key: 'other', value: 3 },
      ],
    })
    const result = await runNode({ operation: 'list', storeName: 'states', prefix: 'cursor:', limit: 10 })
    expect(result.output.count).toBe(2)
    const records = result.output.records as Array<Row>
    expect(records.map(r => r.key).sort()).toEqual(['cursor:a', 'cursor:b'])
  })

  it('deletes a key', async () => {
    const mock = installDb({
      [TABLES.data_stores]: [{ id: 'ds-1', org_id: 'o1', name: 'states' }],
      [TABLES.data_store_rows]: [{ id: 'r1', store_id: 'ds-1', key: 'cursor', value: 1 }],
    })
    const result = await runNode({ operation: 'delete', storeName: 'states', key: 'cursor' })
    expect(result.output.deleted).toBeGreaterThan(0)
    expect(mock.tables[TABLES.data_store_rows]).toHaveLength(0)
  })

  it('increments a numeric row', async () => {
    installDb({
      [TABLES.data_stores]: [{ id: 'ds-1', org_id: 'o1', name: 'counters' }],
      [TABLES.data_store_rows]: [{ id: 'r1', store_id: 'ds-1', key: 'runs', value: 7 }],
    })
    const result = await runNode({ operation: 'increment', storeName: 'counters', key: 'runs', amount: 3 })
    expect(result.output.previous).toBe(7)
    expect(result.output.value).toBe(10)
  })

  it('starts incrementing from zero for a missing key', async () => {
    installDb({ [TABLES.data_stores]: [{ id: 'ds-1', org_id: 'o1', name: 'counters' }], [TABLES.data_store_rows]: [] })
    const result = await runNode({ operation: 'increment', storeName: 'counters', key: 'runs' })
    expect(result.output.previous).toBe(0)
    expect(result.output.value).toBe(1)
  })

  it('refuses to increment a non-numeric row', async () => {
    installDb({
      [TABLES.data_stores]: [{ id: 'ds-1', org_id: 'o1', name: 'counters' }],
      [TABLES.data_store_rows]: [{ id: 'r1', store_id: 'ds-1', key: 'label', value: 'not-a-number' }],
    })
    const result = await runNode({ operation: 'increment', storeName: 'counters', key: 'label' })
    expect(result.error?.code).toBe('NOT_A_NUMBER')
  })

  it('rejects an oversized value write', async () => {
    installDb({ [TABLES.data_stores]: [{ id: 'ds-1', org_id: 'o1', name: 'states' }], [TABLES.data_store_rows]: [] })
    const result = await runNode({ operation: 'set', storeName: 'states', key: 'blob', value: { blob: 'x'.repeat(DATA_STORE_MAX_VALUE_BYTES) } })
    expect(result.error?.code).toBe('VALUE_INVALID')
  })

  it('rejects a keyless write', async () => {
    installDb({ [TABLES.data_stores]: [{ id: 'ds-1', org_id: 'o1', name: 'states' }], [TABLES.data_store_rows]: [] })
    const result = await runNode({ operation: 'set', storeName: 'states', key: '   ', value: 1 })
    expect(result.error?.code).toBe('KEY_REQUIRED')
  })
})

describe('upsertStoreRow budget', () => {
  it('fails closed when the store is at the row cap', async () => {
    const rows = Array.from({ length: DATA_STORE_MAX_ROWS }, (_, i) => ({ id: `r${i}`, store_id: 'ds-1', key: `k${i}`, value: 0 }))
    installDb({ [TABLES.data_stores]: [{ id: 'ds-1', org_id: 'o1', name: 'big' }], [TABLES.data_store_rows]: rows })
    const { upsertStoreRow } = await import('@/services/data-stores')
    const result = await upsertStoreRow('ds-1', 'brand-new-key', '0')
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('STORE_FULL')
  })
})

describe('table-style operations (add, find, update)', () => {
  const leads = () => ({
    [TABLES.data_stores]: [{ id: 'ds-1', org_id: 'o1', name: 'Leads' }],
    [TABLES.data_store_rows]: [
      { id: 'r1', store_id: 'ds-1', key: 'a', value: { Name: 'Ada', Status: 'New' } },
      { id: 'r2', store_id: 'ds-1', key: 'b', value: { Name: 'Tunde', Status: 'approved' } },
      { id: 'r3', store_id: 'ds-1', key: 'c', value: { Name: 'Ngozi', Status: 'Approved ' } },
      { id: 'r4', store_id: 'ds-1', key: 'd', value: 'not-a-table-row' },
      { id: 'r5', store_id: 'ds-2', key: 'e', value: { Name: 'Other store', Status: 'Approved' } },
    ],
  })

  it('finds rows where a column matches, ignoring case and spaces, only in this store', async () => {
    installDb(leads())
    const result = await runNode({ operation: 'find', storeName: 'Leads', column: 'Status', equals: 'Approved' })
    expect(result.error).toBeUndefined()
    expect(result.output.count).toBe(2)
    expect(result.output.found).toBe(true)
    expect((result.output.records as Row[]).map(r => r.key).sort()).toEqual(['b', 'c'])
  })

  it('reports no matches as found:false with a null first row', async () => {
    installDb(leads())
    const result = await runNode({ operation: 'find', storeName: 'Leads', column: 'Status', equals: 'Rejected' })
    expect(result.error).toBeUndefined()
    expect(result.output.found).toBe(false)
    expect(result.output.first).toBeNull()
  })

  it('rejects an unsafe column name when finding', async () => {
    installDb(leads())
    const result = await runNode({ operation: 'find', storeName: 'Leads', column: 'a;drop', equals: 'x' })
    expect(result.error?.code).toBe('COLUMN_INVALID')
  })

  it('adds a row under a generated key, without needing a key', async () => {
    const db = installDb(leads())
    const result = await runNode({ operation: 'add', storeName: 'Leads', value: { Name: 'Bola', Status: 'New' } })
    expect(result.error).toBeUndefined()
    expect(String(result.output.key)).toMatch(/^row_/)
    expect(result.output.created).toBe(true)
    expect(db.tables[TABLES.data_store_rows].some((r: Row) => r.key === result.output.key && r.store_id === 'ds-1')).toBe(true)
  })

  it('accepts the fields as JSON text and refuses anything that is not an object', async () => {
    installDb(leads())
    const asText = await runNode({ operation: 'add', storeName: 'Leads', value: '{"Name":"Chi"}' })
    expect(asText.error).toBeUndefined()
    const bad = await runNode({ operation: 'add', storeName: 'Leads', value: '[1,2]' })
    expect(bad.error?.code).toBe('VALUE_INVALID')
  })

  it('updates only the given columns and keeps the rest', async () => {
    const db = installDb(leads())
    const result = await runNode({ operation: 'update', storeName: 'Leads', key: 'a', value: { Status: 'Contacted' } })
    expect(result.error).toBeUndefined()
    expect(result.output.row).toEqual({ Name: 'Ada', Status: 'Contacted' })
    expect(db.tables[TABLES.data_store_rows].find((r: Row) => r.key === 'a' && r.store_id === 'ds-1')?.value).toEqual({ Name: 'Ada', Status: 'Contacted' })
  })

  it('does not create a row when updating a key that does not exist', async () => {
    const db = installDb(leads())
    const before = db.tables[TABLES.data_store_rows].length
    const result = await runNode({ operation: 'update', storeName: 'Leads', key: 'missing', value: { Status: 'x' } })
    expect(result.error?.code).toBe('ROW_NOT_FOUND')
    expect(db.tables[TABLES.data_store_rows].length).toBe(before)
  })

  it('cannot update a row that holds a plain value', async () => {
    installDb(leads())
    const result = await runNode({ operation: 'update', storeName: 'Leads', key: 'd', value: { Status: 'x' } })
    expect(result.error?.code).toBe('ROW_NOT_OBJECT')
  })

  it('still requires a key for update', async () => {
    installDb(leads())
    const result = await runNode({ operation: 'update', storeName: 'Leads', key: ' ', value: { Status: 'x' } })
    expect(result.error?.code).toBe('KEY_REQUIRED')
  })
})
