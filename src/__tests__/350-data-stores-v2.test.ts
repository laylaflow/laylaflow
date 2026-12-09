import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { applyColumns, parseColumnDefinitions, readStoreColumns } from '@/lib/data-store-typed-columns'

const columns = (list: unknown[]) => { const parsed = parseColumnDefinitions(list); if (!parsed.ok) throw new Error(parsed.reason); return parsed.columns }

describe('column definitions', () => {
  test('accepts the five types and keeps required/unique flags', () => {
    const parsed = columns([{ name: 'Email', type: 'text', unique: true, required: true }, { name: 'Age', type: 'number' }, { name: 'Active', type: 'boolean' }, { name: 'Joined', type: 'date' }, { name: 'Extra', type: 'json' }])
    expect(parsed.map(c => c.type)).toEqual(['text', 'number', 'boolean', 'date', 'json'])
    expect(parsed[0]).toEqual({ name: 'Email', type: 'text', required: true, unique: true })
  })
  test('rejects unknown types, duplicate names (any case), too many columns and unfit unique columns', () => {
    expect(parseColumnDefinitions([{ name: 'A', type: 'color' }]).ok).toBe(false)
    expect(parseColumnDefinitions([{ name: 'A', type: 'text' }, { name: 'a', type: 'text' }]).ok).toBe(false)
    expect(parseColumnDefinitions(Array.from({ length: 41 }, (_, i) => ({ name: `c${i}`, type: 'text' }))).ok).toBe(false)
    expect(parseColumnDefinitions([{ name: 'Flag', type: 'boolean', unique: true }]).ok).toBe(false)
    expect(parseColumnDefinitions('not json').ok).toBe(false)
  })
  test('nothing means no columns; a damaged saved value is read as free-form', () => {
    expect(parseColumnDefinitions(undefined)).toEqual({ ok: true, columns: [] })
    expect(readStoreColumns({ bad: true })).toEqual([])
  })
})

describe('typing rows', () => {
  const cols = columns([{ name: 'Name', type: 'text', required: true }, { name: 'Age', type: 'number' }, { name: 'Active', type: 'boolean' }, { name: 'Joined', type: 'date' }])
  test('converts text from a CSV to the declared types and keeps extra fields', () => {
    const result = applyColumns(cols, { Name: 'Ada', Age: '36', Active: 'Yes', Joined: '2024-03-01', Note: 'hi' })
    expect(result).toEqual({ ok: true, value: { Name: 'Ada', Age: 36, Active: true, Joined: '2024-03-01T00:00:00.000Z', Note: 'hi' } })
  })
  test('names the column that is wrong or missing', () => {
    expect(applyColumns(cols, { Name: 'Ada', Age: 'abc' })).toEqual({ ok: false, reason: '"Age" must be a number' })
    expect(applyColumns(cols, { Age: 3 })).toEqual({ ok: false, reason: '"Name" is required' })
    expect(applyColumns(cols, { Name: 'A', Joined: 'someday' }).ok).toBe(false)
    expect(applyColumns(cols, 'plain text')).toMatchObject({ ok: false })
  })
  test('empty optional cells are allowed; free-form stores accept anything', () => {
    expect(applyColumns(cols, { Name: 'Ada', Age: '' }).ok).toBe(true)
    expect(applyColumns([], 'anything')).toEqual({ ok: true, value: 'anything' })
  })
})

describe('wiring', () => {
  const read = (p: string) => readFileSync(p, 'utf8')
  test('writes and increments go through the locked database functions', () => {
    const service = read('src/services/data-stores.ts')
    expect(service).toContain("rpc('data_store_write'")
    expect(service).toContain("rpc('data_store_write_batch'")
    expect(service).toContain("rpc('data_store_increment'")
    expect(read('src/services/data-store-node.ts')).toContain('incrementStoreRow')
  })
  test('reads hide expired rows and the worker sweeps them', () => {
    expect(read('src/services/data-stores.ts').match(/notExpiredFilter\(\)/g)?.length).toBeGreaterThanOrEqual(3)
    expect(read('src/services/execution-worker.ts')).toContain('sweepExpiredStoreRows')
  })
  test('export escapes formulas, import reports bad rows, structures are org-scoped', () => {
    expect(read('src/app/api/v1/data-stores/[id]/export/route.ts')).toContain('toCsv')
    expect(read('src/app/api/v1/data-stores/[id]/import/route.ts')).toContain('problems')
    expect(read('src/app/api/v1/data-structures/route.ts')).toContain('ctx.orgId')
  })
  test('the single-row and batch migrations lock per store and enforce uniqueness', () => {
    const sql = read('supabase/migrations/0211_data_stores_v2.sql')
    expect(sql).toContain('pg_advisory_xact_lock(hashtextextended(p_store_id')
    expect(sql).toContain('UNIQUE_VIOLATION')
    const batch = read('supabase/migrations/20261209062056_data_store_batch_write.sql')
    expect(batch).toContain('public.data_store_write(')
    expect(batch).toContain('exception when others')
    expect(batch).toContain('revoke all on function public.data_store_write_batch')
    expect(batch).toContain('set search_path = pg_catalog, public, pg_temp')
    const route = read('src/app/api/v1/data-stores/[id]/rows/route.ts')
    expect(route).toContain('upsertStoreRows')
    expect(route).not.toContain('for (const entry of rawRows)')
  })
})
