/**
 * Pure logic for the spreadsheet-style table panel: which columns to show, how a cell is displayed
 * and saved, and the rules for column names and row keys. No browser or server code, so the same
 * rules run on the canvas and in the workflow steps.
 */

export type TableRow = { key: string; value: unknown; created_at?: string; createdAt?: string }

/** Column names are used as plain object keys: keep them short and readable. */
export function validateColumnName(column: unknown): { ok: true; column: string } | { ok: false; reason: string } {
  if (typeof column !== 'string') return { ok: false, reason: 'A column name is required' }
  const trimmed = column.trim()
  if (trimmed.length < 1 || trimmed.length > 60) return { ok: false, reason: 'Column names must be 1-60 characters' }
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u.test(trimmed)) {
    return { ok: false, reason: 'Column names may contain letters, numbers, spaces, dots, dashes and underscores' }
  }
  return { ok: true, column: trimmed }
}

/** A readable, unique-enough key for rows added without one. */
export function newRowKey(now: number = Date.now(), random: number = Math.random()): string {
  return `row_${now.toString(36)}_${Math.floor(random * 36 ** 4).toString(36).padStart(4, '0')}`
}

export function isTableValue(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** Rows that hold columns (objects) show in the grid; plain values do not. */
export function splitRows<T extends { value?: unknown }>(rows: T[]): { tableRows: T[]; plainCount: number } {
  const tableRows = rows.filter((row) => isTableValue(row.value))
  return { tableRows, plainCount: rows.length - tableRows.length }
}

/** Oldest first, so editing a row never makes it jump to the top like a spreadsheet would not. */
export function sortRowsForGrid<T extends { key: string; created_at?: string; createdAt?: string }>(rows: T[]): T[] {
  const stamp = (row: T) => Date.parse(row.created_at ?? row.createdAt ?? '') || 0
  return [...rows].sort((a, b) => stamp(a) - stamp(b) || a.key.localeCompare(b.key))
}

/** Columns in the order they first appear, then any columns added in the panel that no row has yet. */
export function gridColumns(rows: Array<{ value?: unknown }>, extra: string[] = [], max = 30): string[] {
  const seen: string[] = []
  const add = (name: string) => { if (!seen.includes(name) && seen.length < max) seen.push(name) }
  for (const row of rows) {
    if (!isTableValue(row.value)) continue
    for (const name of Object.keys(row.value)) add(name)
  }
  for (const name of extra) add(name)
  return seen
}

/** What a cell shows as text. Nested values are shown as JSON so nothing is hidden. */
export function cellText(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try { return JSON.stringify(value) } catch { return '' }
}

/** Turn the typed text back into a value, keeping numbers and true/false as such when the cell already held one. */
export function parseCell(text: string, previous: unknown): unknown {
  const trimmed = text.trim()
  if (typeof previous === 'number' && trimmed !== '' && Number.isFinite(Number(trimmed))) return Number(trimmed)
  if (typeof previous === 'boolean' && (trimmed === 'true' || trimmed === 'false')) return trimmed === 'true'
  if (previous !== null && typeof previous === 'object') {
    try { return JSON.parse(text) } catch { return text }
  }
  return text
}

/** The row value after one cell changed; every other column stays as it was. */
export function withCell(rowValue: unknown, column: string, text: string): Record<string, unknown> {
  const base = isTableValue(rowValue) ? rowValue : {}
  return { ...base, [column]: parseCell(text, base[column]) }
}

/** A new row with every column present and empty, so the sheet shows all its cells. */
export function emptyRow(columns: string[]): Record<string, unknown> {
  return Object.fromEntries(columns.map((name) => [name, '']))
}

/** Rows grouped into requests of at most `size` (the rows API accepts 100 at a time). */
export function chunk<T>(items: T[], size = 100): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}
