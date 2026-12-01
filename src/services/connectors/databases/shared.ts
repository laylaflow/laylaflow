// Guards shared by the database connectors (Postgres, MySQL). See README.md in this folder.
export class DatabaseInputError extends Error {}

const MAX_SQL_LENGTH = 20_000
const MAX_PARAMS = 100
const MAX_RESULT_BYTES = 2_000_000

/** Remove comments and string contents so keyword and semicolon checks cannot be fooled by them. */
function stripSql(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
}

export function checkedSql(input: Record<string, unknown>): { sql: string; stripped: string } {
  const sql = String(input.sql ?? input.query ?? '').trim().replace(/;+\s*$/, '')
  if (!sql) throw new DatabaseInputError('sql is required')
  if (sql.length > MAX_SQL_LENGTH) throw new DatabaseInputError(`sql is too long (${MAX_SQL_LENGTH} characters maximum)`)
  const stripped = stripSql(sql)
  if (stripped.includes(';')) throw new DatabaseInputError('Only one statement per step. Remove the extra ";" (put values in parameters, not in the text)')
  return { sql, stripped }
}

export function paramList(input: Record<string, unknown>): unknown[] {
  let raw = input.params ?? input.values ?? []
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (!text) raw = []
    else {
      try { raw = JSON.parse(text) } catch { throw new DatabaseInputError('params must be a JSON array, for example ["a@b.com", 5]') }
    }
  }
  if (!Array.isArray(raw)) throw new DatabaseInputError('params must be a list of values, matching $1, $2, ... in the SQL')
  if (raw.length > MAX_PARAMS) throw new DatabaseInputError(`At most ${MAX_PARAMS} parameters`)
  return raw.map(value => (value === undefined ? null : value))
}

export function clampRows(value: unknown, fallback: number, max: number): number {
  const n = Math.floor(Number(value))
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback
}

export function boundRows(rows: Record<string, unknown>[]): { rows: Record<string, unknown>[]; truncatedBySize: boolean } {
  let size = 0
  const kept: Record<string, unknown>[] = []
  for (const row of rows) {
    size += JSON.stringify(row, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)).length
    if (size > MAX_RESULT_BYTES) return { rows: kept, truncatedBySize: true }
    kept.push(row)
  }
  return { rows: kept, truncatedBySize: false }
}

