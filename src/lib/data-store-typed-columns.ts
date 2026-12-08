/**
 * Typed columns for data stores. A store may declare columns; rows written to it are checked and
 * converted to those types (so "42" in a CSV becomes the number 42). Stores without columns stay
 * free-form. Pure logic shared by the node, the API and the tests.
 */
import { validateColumnName } from './table-grid'

export const COLUMN_TYPES = ['text', 'number', 'boolean', 'date', 'json'] as const
export type ColumnType = typeof COLUMN_TYPES[number]
export interface StoreColumn { name: string; type: ColumnType; required?: boolean; unique?: boolean }

export const MAX_STORE_COLUMNS = 40

/** Accepts a list of column definitions (or JSON text of one). Returns clean columns or a reason. */
export function parseColumnDefinitions(input: unknown): { ok: true; columns: StoreColumn[] } | { ok: false; reason: string } {
  let raw: unknown = input
  if (typeof raw === 'string') { try { raw = JSON.parse(raw) } catch { return { ok: false, reason: 'Columns must be a list' } } }
  if (raw === undefined || raw === null) return { ok: true, columns: [] }
  if (!Array.isArray(raw)) return { ok: false, reason: 'Columns must be a list' }
  if (raw.length > MAX_STORE_COLUMNS) return { ok: false, reason: `A store can have at most ${MAX_STORE_COLUMNS} columns` }
  const seen = new Set<string>()
  const columns: StoreColumn[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: false, reason: 'Each column needs a name and a type' }
    const entry = item as Record<string, unknown>
    const name = validateColumnName(entry.name)
    if (!name.ok) return { ok: false, reason: name.reason }
    const type = String(entry.type ?? 'text')
    if (!(COLUMN_TYPES as readonly string[]).includes(type)) return { ok: false, reason: `Column "${name.column}" has an unknown type. Use ${COLUMN_TYPES.join(', ')}.` }
    const key = name.column.toLowerCase()
    if (seen.has(key)) return { ok: false, reason: `Column "${name.column}" is listed twice` }
    seen.add(key)
    if (entry.unique === true && (type === 'json' || type === 'boolean')) return { ok: false, reason: `"${name.column}" cannot be unique: ${type} columns have too few distinct values to identify a row` }
    columns.push({ name: name.column, type: type as ColumnType, ...(entry.required === true ? { required: true } : {}), ...(entry.unique === true ? { unique: true } : {}) })
  }
  return { ok: true, columns }
}

/** Read the columns saved on a store; anything malformed counts as "no columns". */
export function readStoreColumns(raw: unknown): StoreColumn[] {
  const parsed = parseColumnDefinitions(raw)
  return parsed.ok ? parsed.columns : []
}

function coerceCell(type: ColumnType, value: unknown): { ok: true; value: unknown } | { ok: false; expected: string } {
  switch (type) {
    case 'text':
      if (typeof value === 'string') return { ok: true, value }
      if (typeof value === 'number' || typeof value === 'boolean') return { ok: true, value: String(value) }
      return { ok: false, expected: 'text' }
    case 'number': {
      if (typeof value === 'number' && Number.isFinite(value)) return { ok: true, value }
      if (typeof value === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(value)) return { ok: true, value: Number(value) }
      return { ok: false, expected: 'a number' }
    }
    case 'boolean': {
      if (typeof value === 'boolean') return { ok: true, value }
      if (typeof value === 'string') { const t = value.trim().toLowerCase(); if (t === 'true' || t === 'yes') return { ok: true, value: true }; if (t === 'false' || t === 'no') return { ok: true, value: false } }
      return { ok: false, expected: 'true or false' }
    }
    case 'date': {
      if (typeof value !== 'string' && typeof value !== 'number') return { ok: false, expected: 'a date' }
      const time = typeof value === 'number' ? value : Date.parse(value)
      return Number.isFinite(time) ? { ok: true, value: new Date(time).toISOString() } : { ok: false, expected: 'a date' }
    }
    case 'json':
      return { ok: true, value }
  }
}

/**
 * Check one row against a store's columns. Declared columns are converted to their type; extra
 * fields pass through unchanged. Empty values are allowed unless the column is required.
 */
export function applyColumns(columns: StoreColumn[], value: unknown): { ok: true; value: unknown } | { ok: false; reason: string } {
  if (columns.length === 0) return { ok: true, value }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: 'This store has columns, so each row must be an object like {"Name": "Ada"}' }
  const out: Record<string, unknown> = { ...(value as Record<string, unknown>) }
  for (const column of columns) {
    const cell = out[column.name]
    const empty = cell === undefined || cell === null || cell === ''
    if (empty) {
      if (column.required) return { ok: false, reason: `"${column.name}" is required` }
      continue
    }
    const coerced = coerceCell(column.type, cell)
    if (!coerced.ok) return { ok: false, reason: `"${column.name}" must be ${coerced.expected}` }
    out[column.name] = coerced.value
  }
  return { ok: true, value: out }
}
