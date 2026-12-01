/**
 * Persistent workflow data stores — org-scoped key/value collections a
 * workflow reads and writes between runs (cursors, dedup lists, counters,
 * small lookup tables).
 *
 * Storage shape: `data_stores` (one row per store, unique per org+name) and
 * `data_store_rows` (unique per store+key, JSONB value). All access goes
 * through this service on the service-role client; RLS on both tables is
 * enabled with no policies, so no other path exists.
 *
 * Bounds (fail closed, not advisory):
 *  - name: 1..120 chars, printable, unique per org
 *  - key: 1..200 chars
 *  - value: at most 32 KB of canonical JSON
 *  - rows per store: DATA_STORE_MAX_ROWS; the upsert path hard-fails past it
 *  - stores per org: plan-gated (checkDataStoreLimit)
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkDataStoreLimit } from '@/lib/plan-limits'
import { validateColumnName, newRowKey } from '@/lib/table-grid'

export const DATA_STORE_MAX_NAME_CHARS = 120
export const DATA_STORE_MAX_KEY_CHARS = 200
export const DATA_STORE_MAX_VALUE_BYTES = 32 * 1024
export const DATA_STORE_MAX_ROWS = 5_000
export const DATA_STORE_MAX_STORES_HARD_CAP = 100

export interface DataStoreRow {
  id: string
  store_id: string
  key: string
  value: unknown
  created_at: string
  updated_at: string
}

export interface DataStoreUpsertResult {
  ok: boolean
  row?: DataStoreRow
  error?: { code: string; message: string }
}

/** Validate a store name; returns the trimmed name or a reason. */
export function validateStoreName(name: unknown): { ok: true; name: string } | { ok: false; reason: string } {
  if (typeof name !== 'string') return { ok: false, reason: 'Store name is required' }
  const trimmed = name.trim()
  if (trimmed.length < 1 || trimmed.length > DATA_STORE_MAX_NAME_CHARS) {
    return { ok: false, reason: `Store name must be 1-${DATA_STORE_MAX_NAME_CHARS} characters` }
  }
  // Keep names readable and referenceable from the node's storeName field.
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u.test(trimmed)) {
    return { ok: false, reason: 'Store name may contain letters, numbers, spaces, dots, dashes and underscores' }
  }
  return { ok: true, name: trimmed }
}

/** Validate a row key; returns the key or a reason. */
export function validateRowKey(key: unknown): { ok: true; key: string } | { ok: false; reason: string } {
  if (typeof key !== 'string') return { ok: false, reason: 'A row key is required' }
  const trimmed = key.trim()
  if (trimmed.length < 1 || trimmed.length > DATA_STORE_MAX_KEY_CHARS) {
    return { ok: false, reason: `Row keys must be 1-${DATA_STORE_MAX_KEY_CHARS} characters` }
  }
  return { ok: true, key: trimmed }
}

/** Validate a row value; returns the canonical JSON string or a reason. */
export function validateRowValue(value: unknown): { ok: true; json: string } | { ok: false; reason: string } {
  let json: string
  try {
    json = JSON.stringify(value ?? null)
  } catch {
    return { ok: false, reason: 'Row value must be valid JSON' }
  }
  if (Buffer.byteLength(json, 'utf8') > DATA_STORE_MAX_VALUE_BYTES) {
    return { ok: false, reason: `Row value exceeds the ${Math.floor(DATA_STORE_MAX_VALUE_BYTES / 1024)} KB limit` }
  }
  return { ok: true, json }
}

/** Resolve an org's data store by id or by name (the node references stores by name). */
export async function resolveStore(orgId: string, ref: { id?: string; name?: string }): Promise<{ id: string; name: string } | null> {
  if (ref.id) {
    const { data, error } = await supabaseAdmin
      .from(TABLES.data_stores)
      .select('id, name')
      .eq('id', ref.id)
      .eq('org_id', orgId)
      .maybeSingle()
    if (error || !data) return null
    return { id: String(data.id), name: String(data.name) }
  }
  if (ref.name) {
    const { data, error } = await supabaseAdmin
      .from(TABLES.data_stores)
      .select('id, name')
      .eq('org_id', orgId)
      .eq('name', ref.name)
      .maybeSingle()
    if (error || !data) return null
    return { id: String(data.id), name: String(data.name) }
  }
  return null
}

/**
 * Upsert one row by key inside a per-store row budget. The budget is
 * enforced by counting before insert: under concurrent writers the count can
 * race, so the store-level uniqueness plus count makes the worst case one
 * extra row, never unbounded growth.
 */
export async function upsertStoreRow(storeId: string, key: string, valueJson: string): Promise<DataStoreUpsertResult> {
  const { count, error: countError } = await supabaseAdmin
    .from(TABLES.data_store_rows)
    .select('id', { count: 'exact', head: true })
    .eq('store_id', storeId)
  if (countError) return { ok: false, error: { code: 'STORE_READ_FAILED', message: 'Failed to read the data store' } }
  const existingRow = await supabaseAdmin
    .from(TABLES.data_store_rows)
    .select('id')
    .eq('store_id', storeId)
    .eq('key', key)
    .maybeSingle()
  if (existingRow.error) return { ok: false, error: { code: 'STORE_READ_FAILED', message: 'Failed to read the data store' } }

  const isUpdate = Boolean(existingRow.data?.id)
  if (!isUpdate && (count ?? 0) >= DATA_STORE_MAX_ROWS) {
    return { ok: false, error: { code: 'STORE_FULL', message: `This data store is full (${DATA_STORE_MAX_ROWS} rows). Delete rows before adding more.` } }
  }

  const { data, error } = await supabaseAdmin
    .from(TABLES.data_store_rows)
    .upsert(
      { store_id: storeId, key, value: JSON.parse(valueJson) },
      { onConflict: 'store_id,key' },
    )
    .select('id, store_id, key, value, created_at, updated_at')
    .single()
  if (error || !data) {
    return { ok: false, error: { code: 'STORE_WRITE_FAILED', message: 'Failed to write the data store row' } }
  }
  return { ok: true, row: data as unknown as DataStoreRow }
}

/** Read rows for a store, newest-updated first, bounded. */
export async function listStoreRows(storeId: string, options?: { limit?: number; prefix?: string }): Promise<DataStoreRow[]> {
  const limit = Math.min(Math.max(Number(options?.limit) || 100, 1), 500)
  let query = supabaseAdmin
    .from(TABLES.data_store_rows)
    .select('id, store_id, key, value, created_at, updated_at')
    .eq('store_id', storeId)
    .order('updated_at', { ascending: false })
    .limit(limit)
  if (options?.prefix) query = query.like('key', `${options.prefix}%`)
  const { data, error } = await query
  if (error || !data) return []
  return data as unknown as DataStoreRow[]
}

/** One row by exact key (no row-count window, unlike listing). Null when absent. Throws on a read failure. */
export async function getStoreRow(storeId: string, key: string): Promise<DataStoreRow | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.data_store_rows)
    .select('id, store_id, key, value, created_at, updated_at')
    .eq('store_id', storeId)
    .eq('key', key)
    .maybeSingle()
  if (error) throw new Error('Failed to read the data store')
  return (data as unknown as DataStoreRow | null) ?? null
}

/** Delete the longest-untouched row so a log-style store keeps working at its row limit. */
export async function deleteOldestStoreRow(storeId: string): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from(TABLES.data_store_rows)
    .select('id')
    .eq('store_id', storeId)
    .order('updated_at', { ascending: true })
    .limit(1)
  const id = data?.[0]?.id
  if (!id) return false
  const { error } = await supabaseAdmin.from(TABLES.data_store_rows).delete().eq('id', id)
  return !error
}

/**
 * Create a store on first use (for templates that keep their own log). Same rules as the
 * Data Stores page: plan limit first, then the hard cap. A concurrent create is tolerated.
 */
export async function createStoreIfMissing(orgId: string, name: string, description: string): Promise<{ id: string; name: string } | { error: string }> {
  const planCheck = await checkDataStoreLimit(orgId)
  if (!planCheck.allowed) return { error: planCheck.reason ?? 'Your plan does not allow another data store' }
  const { count } = await supabaseAdmin.from(TABLES.data_stores).select('id', { count: 'exact', head: true }).eq('org_id', orgId)
  if ((count ?? 0) >= DATA_STORE_MAX_STORES_HARD_CAP) return { error: `An organization can have at most ${DATA_STORE_MAX_STORES_HARD_CAP} data stores` }
  const { data, error } = await supabaseAdmin.from(TABLES.data_stores).insert({ org_id: orgId, name, description }).select('id, name').single()
  if (error) {
    if (error.code === '23505') {
      const existing = await resolveStore(orgId, { name })
      if (existing) return existing
    }
    return { error: 'Could not create the data store' }
  }
  return { id: String(data.id), name: String(data.name) }
}

/** Delete rows by exact keys; returns the number of rows actually deleted. */
export async function deleteStoreRows(storeId: string, keys: string[]): Promise<number> {
  if (keys.length === 0) return 0
  const { data, error } = await supabaseAdmin
    .from(TABLES.data_store_rows)
    .delete()
    .eq('store_id', storeId)
    .in('key', keys)
    .select('id')
  if (error || !data) return 0
  return data.length
}

export { validateColumnName, newRowKey }

/** Every row of a store, newest-updated first, capped at the store row limit. */
export async function listAllStoreRows(storeId: string): Promise<DataStoreRow[]> {
  const out: DataStoreRow[] = []
  const pageSize = 500
  while (out.length < DATA_STORE_MAX_ROWS) {
    const { data, error } = await supabaseAdmin
      .from(TABLES.data_store_rows)
      .select('id, store_id, key, value, created_at, updated_at')
      .eq('store_id', storeId)
      .order('updated_at', { ascending: false })
      .range(out.length, out.length + pageSize - 1)
    if (error || !data || data.length === 0) break
    out.push(...(data as unknown as DataStoreRow[]))
    if (data.length < pageSize) break
  }
  return out.slice(0, DATA_STORE_MAX_ROWS)
}

/** Rows whose value is an object with `column` equal to `equals` (compared as text, trimmed, case-insensitive). */
export function filterRowsByColumn(rows: DataStoreRow[], column: string, equals: unknown): DataStoreRow[] {
  const wanted = String(equals ?? '').trim().toLowerCase()
  return rows.filter((row) => {
    const value = row.value
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const cell = (value as Record<string, unknown>)[column]
    if (cell === undefined || cell === null) return wanted === ''
    return String(cell).trim().toLowerCase() === wanted
  })
}
