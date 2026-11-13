import { executeIntegrationOperation } from './integration-manager'
import type { NodeExecutor, NodeExecutorInput, NodeExecutorOutput } from './node-executor-registry'

/**
 * Workflow node `spreadsheet`: read rows from, or append rows to, a Google Sheet using a project
 * Google Sheets credential. Node data:
 *   operation   'read_rows' (default) or 'append_row'
 *   credentialId  a Google Sheets OAuth2 credential of this project
 *   spreadsheet   the spreadsheet id or its full link (templates allowed)
 *   range         A1 notation such as "Leads!A1:F500", or just the sheet name (templates allowed)
 *   headerRow     read only: treat the first row as column names (default true)
 *   maxRows       read only: rows to keep, at most 5000 (default 1000)
 *   values        append only: one row as an array, or several rows as an array of arrays
 *
 * Reads are idempotent. Appends are never retried automatically. Token refresh, credential scope
 * (project, organization, integration, still valid) and the provider call all go through
 * executeIntegrationOperation, the same path agents use.
 */

export const SPREADSHEET_OPERATIONS = ['read_rows', 'append_row'] as const
export type SpreadsheetOperation = typeof SPREADSHEET_OPERATIONS[number]

export const DEFAULT_MAX_ROWS = 1000
export const HARD_MAX_ROWS = 5000
const MAX_APPEND_ROWS = 1000
const MAX_APPEND_COLUMNS = 200
const MAX_CELL_CHARS = 50_000

/** A spreadsheet id, or a docs.google.com/spreadsheets link containing one. Null when it is neither. */
export function parseSpreadsheetId(input: unknown): string | null {
  const text = typeof input === 'string' ? input.trim() : ''
  if (!text) return null
  const fromLink = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{10,100})(?:[/?#]|$)/.exec(text)
  const id = fromLink ? fromLink[1] : text
  // The id is placed in an API path, so nothing else may get through.
  return /^[A-Za-z0-9_-]{10,100}$/.test(id) ? id : null
}

/** Column names from a header row: trimmed, blanks become column_N, repeats get _2, _3. */
export function headerNames(row: readonly unknown[]): string[] {
  const seen = new Map<string, number>()
  return row.map((cell, index) => {
    const base = String(cell ?? '').trim() || `column_${index + 1}`
    const count = (seen.get(base) || 0) + 1
    seen.set(base, count)
    return count === 1 ? base : `${base}_${count}`
  })
}

export function rowsToRecords(rows: readonly (readonly unknown[])[], headerRow: boolean): { headers: string[]; records: Record<string, unknown>[] } {
  if (!headerRow) return { headers: [], records: [] }
  const [head = [], ...body] = rows
  const headers = headerNames(head)
  const records = body.map(row => Object.fromEntries(headers.map((name, index) => [name, row[index] ?? ''])))
  return { headers, records }
}

/**
 * Text that a spreadsheet would run as a formula or link ("=IMPORTDATA(...)", "@SUM(...)") is stored
 * as plain text instead. Values come from webhooks and AI replies, which must not be able to plant
 * formulas that read the rest of the sheet. Real numbers and numeric strings such as "-5" are kept.
 */
export function neutralizeFormula(text: string): string {
  if (/^[=@\t\r]/.test(text)) return `'${text}`
  if (/^[+-]/.test(text) && !/^[+-]?\d[\d.,]*(?:e[+-]?\d+)?$/i.test(text)) return `'${text}`
  return text
}

/** One row (array of values) or several (array of arrays) as rows of cells, or an error message. */
export function normalizeAppendRows(values: unknown): { rows: Array<Array<string | number | boolean>> } | { error: string } {
  let input = values
  if (typeof input === 'string') {
    try { input = JSON.parse(input) } catch { return { error: 'Row values must be a JSON array, for example ["Ana", "ana@example.com"]' } }
  }
  if (!Array.isArray(input) || input.length === 0) return { error: 'Row values must be a non-empty array' }
  const table = input.every(item => Array.isArray(item)) ? input as unknown[][] : [input as unknown[]]
  if (table.length > MAX_APPEND_ROWS) return { error: `At most ${MAX_APPEND_ROWS} rows can be appended at once` }
  const rows: Array<Array<string | number | boolean>> = []
  for (const row of table) {
    if (row.length === 0) return { error: 'A row to append has no values' }
    if (row.length > MAX_APPEND_COLUMNS) return { error: `A row can have at most ${MAX_APPEND_COLUMNS} columns` }
    rows.push(row.map(cell => {
      if (typeof cell === 'number') return Number.isFinite(cell) ? cell : ''
      if (typeof cell === 'boolean') return cell
      if (cell === null || cell === undefined) return ''
      const text = typeof cell === 'string' ? cell : JSON.stringify(cell)
      return neutralizeFormula(text.length > MAX_CELL_CHARS ? text.slice(0, MAX_CELL_CHARS) : text)
    }))
  }
  return { rows }
}

export interface SpreadsheetDeps {
  run: typeof executeIntegrationOperation
}

const fail = (message: string, code: string, started: number, retryable = false): NodeExecutorOutput => ({
  output: {}, error: { message, code, retryable }, durationMs: Date.now() - started,
})

export function createSpreadsheetExecutor(deps: SpreadsheetDeps): NodeExecutor {
  return {
    type: 'spreadsheet',
    async execute(input: NodeExecutorInput): Promise<NodeExecutorOutput> {
      const started = Date.now()
      const { node, orgId, projectId, signal } = input
      const operation = String(node.data.operation || 'read_rows')
      if (!(SPREADSHEET_OPERATIONS as readonly string[]).includes(operation)) return fail('Choose Read rows or Append rows', 'SPREADSHEET_CONFIG', started)
      const credentialId = String(node.data.credentialId || node.data.credential_id || '')
      if (!credentialId) return fail('Select a Google Sheets connection for this step', 'SPREADSHEET_CREDENTIAL_REQUIRED', started)
      if (!orgId || !projectId) return fail('Spreadsheet steps need an organization and project context', 'SPREADSHEET_CONFIG', started)
      const spreadsheetId = parseSpreadsheetId(node.data.spreadsheet)
      if (!spreadsheetId) return fail('Enter the spreadsheet id or its full Google Sheets link', 'SPREADSHEET_CONFIG', started)
      const range = typeof node.data.range === 'string' ? node.data.range.trim() : ''
      if (!range) return fail('Enter a range such as Leads!A1:F500, or the sheet name', 'SPREADSHEET_CONFIG', started)
      const scope = { projectId, integrationId: 'google_sheets', requireValid: true, orgId }

      if (operation === 'append_row') {
        const normalized = normalizeAppendRows(node.data.values)
        if ('error' in normalized) return fail(normalized.error, 'SPREADSHEET_CONFIG', started)
        const result = await deps.run(credentialId, 'append_row', { spreadsheet_id: spreadsheetId, range, values: normalized.rows }, signal, scope)
        if (result.error) return fail(result.error, result.code || 'SPREADSHEET_PROVIDER_ERROR', started, result.retryable === true)
        const data = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, unknown>
        return { output: { updatedRange: data.updatedRange ?? null, updatedRows: data.updatedRows ?? normalized.rows.length }, durationMs: Date.now() - started }
      }

      const headerRow = node.data.headerRow !== false
      const configured = Number(node.data.maxRows)
      const maxRows = Number.isFinite(configured) && configured > 0 ? Math.min(HARD_MAX_ROWS, Math.trunc(configured)) : DEFAULT_MAX_ROWS
      const result = await deps.run(credentialId, 'read_rows', { spreadsheet_id: spreadsheetId, range, major_dimension: 'ROWS' }, signal, scope)
      if (result.error) return fail(result.error, result.code || 'SPREADSHEET_PROVIDER_ERROR', started, result.retryable === true)
      const data = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, unknown>
      const all = Array.isArray(data.rows) ? data.rows.filter((row): row is unknown[] => Array.isArray(row)) : []
      // With a header row the limit counts data rows, so the header itself never uses it up.
      const keep = headerRow ? maxRows + 1 : maxRows
      const rows = all.slice(0, keep)
      const { headers, records } = rowsToRecords(rows, headerRow)
      return {
        output: { rows, headers, records, count: headerRow ? Math.max(0, rows.length - 1) : rows.length, range: data.range ?? range, truncated: all.length > keep },
        durationMs: Date.now() - started,
      }
    },
  }
}

export const spreadsheetExecutor = createSpreadsheetExecutor({ run: executeIntegrationOperation })
