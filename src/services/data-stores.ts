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
import { applyColumns, readStoreColumns, type StoreColumn } from '@/lib/data-store-typed-columns'
import logger from '@/lib/logger'
import { ServiceError } from '@/lib/service-errors'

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
/** The default identifier name. A table with no key field keeps the original behaviour. */
export const DATA_STORE_DEFAULT_KEY_FIELD = 'key'
const KEY_FIELD_PATTERN = /^[a-z_][a-z0-9_]{0,63}$/

export function validateKeyField(value: unknown): { ok: true; keyField: string | null } | { ok: false; reason: string } {
  if (value === null || value === undefined || value === '' || value === DATA_STORE_DEFAULT_KEY_FIELD) return { ok: true, keyField: null }
  if (typeof value !== 'string' || !KEY_FIELD_PATTERN.test(value)) {
    return { ok: false, reason: 'The key field must start with a letter or underscore and use only lowercase letters, numbers and underscores (up to 64 characters)' }
  }
  return { ok: true, keyField: value }
}

/** The table's custom key field name, or null for the default. Read failures fall back to the default. */
export async function getStoreKeyField(storeId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin.from(TABLES.data_stores).select('key_field').eq('id', storeId).maybeSingle()
  if (error) {
    logger.error({ storeId, error }, 'Data Store key field could not be read')
    return null
  }
  const keyField = (data as { key_field?: unknown } | null)?.key_field
  return typeof keyField === 'string' && keyField.length > 0 ? keyField : null
}

export async function resolveStore(orgId: string, ref: { id?: string; name?: string }): Promise<{ id: string; name: string } | null> {
  if (ref.id) {
    const { data, error } = await supabaseAdmin
      .from(TABLES.data_stores)
      .select('id, name')
      .eq('id', ref.id)
      .eq('org_id', orgId)
      .maybeSingle()
    if (error) {
      logger.error({ orgId, storeId: ref.id, error }, 'Data Store ownership lookup failed')
      throw new ServiceError('DATA_STORE_LOOKUP_FAILED', 503, 'Data Store service temporarily unavailable', error)
    }
    if (!data) return null
    return { id: String(data.id), name: String(data.name) }
  }
  if (ref.name) {
    const { data, error } = await supabaseAdmin
      .from(TABLES.data_stores)
      .select('id, name')
      .eq('org_id', orgId)
      .eq('name', ref.name)
      .maybeSingle()
    if (error) {
      logger.error({ orgId, storeName: ref.name, error }, 'Data Store ownership lookup failed')
      throw new ServiceError('DATA_STORE_LOOKUP_FAILED', 503, 'Data Store service temporarily unavailable', error)
    }
    if (!data) return null
    return { id: String(data.id), name: String(data.name) }
  }
  return null
}

/** PostgREST filter that hides rows whose expiry has passed (they are deleted by the next write or sweep). */
export function notExpiredFilter(now: Date = new Date()): string {
  return `expires_at.is.null,expires_at.gt.${now.toISOString()}`
}

/** The typed columns saved on a store (empty when it is free-form). */
export async function getStoreColumns(storeId: string): Promise<StoreColumn[]> {
  const { data, error } = await supabaseAdmin.from(TABLES.data_stores).select('columns').eq('id', storeId).maybeSingle()
  if (error) {
    logger.error({ storeId, error }, 'Data Store column definitions could not be read')
    throw new ServiceError('DATA_STORE_COLUMNS_READ_FAILED', 503, 'Data Store service temporarily unavailable', error)
  }
  if (!data) throw new ServiceError('DATA_STORE_NOT_FOUND', 404, 'Data Store not found')
  return readStoreColumns((data as { columns?: unknown } | null)?.columns)
}

const WRITE_ERRORS: Record<string, string> = {
  STORE_FULL: `This data store is full (${DATA_STORE_MAX_ROWS} rows). Delete rows before adding more.`,
  STORE_NOT_FOUND: 'That data store no longer exists',
}

/**
 * Upsert one row by key. The value is checked against the store's typed columns first; then one
 * database function applies the row cap, unique columns and expiry under a per-store lock, so two
 * runs writing at once cannot both slip past a limit.
 */
export async function upsertStoreRow(storeId: string, key: string, valueJson: string): Promise<DataStoreUpsertResult> {
  let value: unknown = JSON.parse(valueJson)
  const columns = await getStoreColumns(storeId)
  if (columns.length > 0) {
    const checked = applyColumns(columns, value)
    if (!checked.ok) return { ok: false, error: { code: 'COLUMN_TYPE_INVALID', message: checked.reason } }
    value = checked.value
    const again = validateRowValue(value)
    if (!again.ok) return { ok: false, error: { code: 'VALUE_INVALID', message: again.reason } }
  }
  const { data, error } = await supabaseAdmin.rpc('data_store_write', { p_store_id: storeId, p_key: key, p_value: value, p_max_rows: DATA_STORE_MAX_ROWS })
  if (error || !data) {
    logger.error({ error, storeId }, 'Data store write failed')
    return { ok: false, error: { code: 'STORE_WRITE_FAILED', message: 'Failed to write the data store row' } }
  }
  const result = data as { ok: boolean; code?: string; column?: string; existingKey?: string; row?: DataStoreRow }
  if (!result.ok) {
    if (result.code === 'UNIQUE_VIOLATION') return { ok: false, error: { code: 'UNIQUE_VIOLATION', message: `Another row (${result.existingKey}) already has that "${result.column}". It must be unique.` } }
    return { ok: false, error: { code: result.code || 'STORE_WRITE_FAILED', message: WRITE_ERRORS[result.code || ''] || 'Failed to write the data store row' } }
  }
  return { ok: true, row: result.row }
}

export interface DataStoreBatchUpsertResult {
  ok: boolean
  rows?: DataStoreRow[]
  error?: { code: string; message: string }
}

/**
 * Validate every row before entering one database transaction. The SQL function uses a
 * per-store advisory lock and a subtransaction, so a constraint or storage failure rolls
 * back the entire batch rather than leaving a partially applied request.
 */
export async function upsertStoreRows(
  storeId: string,
  entries: Array<{ key: unknown; value: unknown }>,
): Promise<DataStoreBatchUpsertResult> {
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 100) {
    return { ok: false, error: { code: 'INVALID_BATCH', message: 'A batch must contain between 1 and 100 rows' } }
  }

  const columns = await getStoreColumns(storeId)
  const seenKeys = new Set<string>()
  const prepared: Array<{ key: string; value: unknown }> = []
  for (const entry of entries) {
    const keyCheck = validateRowKey(entry?.key)
    if (!keyCheck.ok) return { ok: false, error: { code: 'INVALID_KEY', message: keyCheck.reason } }
    if (seenKeys.has(keyCheck.key)) {
      return { ok: false, error: { code: 'DUPLICATE_KEY', message: 'Each row key may appear only once in a batch' } }
    }
    seenKeys.add(keyCheck.key)

    const valueCheck = validateRowValue(entry.value)
    if (!valueCheck.ok) return { ok: false, error: { code: 'VALUE_INVALID', message: valueCheck.reason } }
    let value: unknown = JSON.parse(valueCheck.json)
    if (columns.length > 0) {
      const typed = applyColumns(columns, value)
      if (!typed.ok) return { ok: false, error: { code: 'COLUMN_TYPE_INVALID', message: typed.reason } }
      value = typed.value
      const typedSize = validateRowValue(value)
      if (!typedSize.ok) return { ok: false, error: { code: 'VALUE_INVALID', message: typedSize.reason } }
    }
    prepared.push({ key: keyCheck.key, value })
  }

  const { data, error } = await supabaseAdmin.rpc('data_store_write_batch', {
    p_store_id: storeId,
    p_rows: prepared,
    p_max_rows: DATA_STORE_MAX_ROWS,
  })
  if (error || !data) {
    logger.error({ storeId, error, rowCount: prepared.length }, 'Data Store batch write failed')
    return { ok: false, error: { code: 'STORE_WRITE_FAILED', message: 'Failed to write the data store rows' } }
  }

  const result = data as { ok: boolean; code?: string; column?: string; existingKey?: string; rows?: DataStoreRow[] }
  if (!result.ok) {
    if (result.code === 'UNIQUE_VIOLATION') {
      return { ok: false, error: { code: 'UNIQUE_VIOLATION', message: `Another row (${result.existingKey}) already has that "${result.column}". It must be unique.` } }
    }
    const messages: Record<string, string> = {
      ...WRITE_ERRORS,
      INVALID_BATCH: 'The batch payload is invalid',
      INVALID_KEY: 'A row key is invalid',
      VALUE_INVALID: 'A row value is invalid',
      STORE_WRITE_FAILED: 'Failed to write the data store rows',
    }
    return { ok: false, error: { code: result.code || 'STORE_WRITE_FAILED', message: messages[result.code || ''] || 'Failed to write the data store rows' } }
  }
  return { ok: true, rows: Array.isArray(result.rows) ? result.rows : [] }
}

/** Atomically add to a numeric row (a missing row starts at 0). */
export async function incrementStoreRow(storeId: string, key: string, amount: number): Promise<{ ok: true; previous: number; value: number } | { ok: false; error: { code: string; message: string } }> {
  const { data, error } = await supabaseAdmin.rpc('data_store_increment', { p_store_id: storeId, p_key: key, p_amount: amount, p_max_rows: DATA_STORE_MAX_ROWS })
  if (error || !data) {
    logger.error({ error, storeId }, 'Data store increment failed')
    return { ok: false, error: { code: 'STORE_WRITE_FAILED', message: 'Failed to write the data store row' } }
  }
  const result = data as { ok: boolean; code?: string; previous?: number; value?: number }
  if (!result.ok) {
    if (result.code === 'NOT_A_NUMBER') return { ok: false, error: { code: 'NOT_A_NUMBER', message: `Cannot increment "${key}": the stored value is not a number` } }
    return { ok: false, error: { code: result.code || 'STORE_WRITE_FAILED', message: WRITE_ERRORS[result.code || ''] || 'Failed to write the data store row' } }
  }
  return { ok: true, previous: Number(result.previous), value: Number(result.value) }
}

/** Delete rows whose expiry has passed. Returns how many went. */
export async function sweepExpiredStoreRows(): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.data_store_rows)
    .delete()
    .lt('expires_at', new Date().toISOString())
    .select('id')
  if (error) {
    logger.error({ error }, 'Expired data store row sweep failed')
    throw new ServiceError('DATA_STORE_EXPIRY_SWEEP_FAILED', 503, 'Data Store service temporarily unavailable', error)
  }
  return data?.length ?? 0
}

/** Read rows for a store, newest-updated first, bounded. */
export async function listStoreRows(storeId: string, options?: { limit?: number; prefix?: string }): Promise<DataStoreRow[]> {
  const limit = Math.min(Math.max(Number(options?.limit) || 100, 1), 500)
  let query = supabaseAdmin
    .from(TABLES.data_store_rows)
    .select('id, store_id, key, value, created_at, updated_at')
    .eq('store_id', storeId)
    .or(notExpiredFilter())
    .order('updated_at', { ascending: false })
    .limit(limit)
  if (options?.prefix) query = query.like('key', `${options.prefix}%`)
  const { data, error } = await query
  if (error || !data) {
    logger.error({ storeId, error }, 'Data Store rows could not be read')
    throw new ServiceError('DATA_STORE_ROWS_READ_FAILED', 503, 'Data Store service temporarily unavailable', error)
  }
  return data as unknown as DataStoreRow[]
}

/** One row by exact key (no row-count window, unlike listing). Null when absent. Throws on a read failure. */
export async function getStoreRow(storeId: string, key: string): Promise<DataStoreRow | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.data_store_rows)
    .select('id, store_id, key, value, created_at, updated_at')
    .eq('store_id', storeId)
    .eq('key', key)
    .or(notExpiredFilter())
    .maybeSingle()
  if (error) {
    logger.error({ storeId, key, error }, 'Data Store row lookup failed')
    throw new ServiceError('DATA_STORE_ROW_READ_FAILED', 503, 'Data Store service temporarily unavailable', error)
  }
  return (data as unknown as DataStoreRow | null) ?? null
}

/** Delete the longest-untouched row so a log-style store keeps working at its row limit. */
export async function deleteOldestStoreRow(storeId: string): Promise<boolean> {
  const { data, error: lookupError } = await supabaseAdmin
    .from(TABLES.data_store_rows)
    .select('id')
    .eq('store_id', storeId)
    .order('updated_at', { ascending: true })
    .limit(1)
  if (lookupError) {
    logger.error({ storeId, error: lookupError }, 'Oldest Data Store row lookup failed')
    throw new ServiceError('DATA_STORE_DELETE_LOOKUP_FAILED', 503, 'Data Store service temporarily unavailable', lookupError)
  }
  const id = data?.[0]?.id
  if (!id) return false
  const { error: deleteError } = await supabaseAdmin.from(TABLES.data_store_rows).delete().eq('id', id)
  if (deleteError) {
    logger.error({ storeId, rowId: id, error: deleteError }, 'Oldest Data Store row deletion failed')
    throw new ServiceError('DATA_STORE_DELETE_FAILED', 503, 'Data Store service temporarily unavailable', deleteError)
  }
  return true
}

/**
 * Create a store on first use (for templates that keep their own log). Same rules as the
 * Data Stores page: plan limit first, then the hard cap. A concurrent create is tolerated.
 */
export async function createStoreIfMissing(orgId: string, name: string, description: string): Promise<{ id: string; name: string } | { error: string }> {
  const planCheck = await checkDataStoreLimit(orgId)
  if (!planCheck.allowed) return { error: planCheck.reason ?? 'Your plan does not allow another data store' }
  const { count, error: countError } = await supabaseAdmin.from(TABLES.data_stores).select('id', { count: 'exact', head: true }).eq('org_id', orgId)
  if (countError || count === null) {
    logger.error({ orgId, error: countError }, 'Could not verify organization Data Store count')
    return { error: 'Could not verify the organization Data Store limit' }
  }
  if (count >= DATA_STORE_MAX_STORES_HARD_CAP) return { error: `An organization can have at most ${DATA_STORE_MAX_STORES_HARD_CAP} data stores` }
  const { data, error } = await supabaseAdmin.from(TABLES.data_stores).insert({ org_id: orgId, name, description }).select('id, name').single()
  if (error) {
    logger.error({ orgId, storeName: name, error }, 'Could not create Data Store')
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
  if (error || !data) {
    logger.error({ storeId, keyCount: keys.length, error }, 'Data Store row deletion failed')
    throw new ServiceError('DATA_STORE_DELETE_FAILED', 503, 'Data Store service temporarily unavailable', error)
  }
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
      .or(notExpiredFilter())
      .order('updated_at', { ascending: false })
      .range(out.length, out.length + pageSize - 1)
    if (error) {
      logger.error({ storeId, cursor: out.length, error }, 'Data Store export pagination failed')
      throw new ServiceError('DATA_STORE_EXPORT_READ_FAILED', 503, 'Data Store service temporarily unavailable', error)
    }
    if (!data || data.length === 0) break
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
