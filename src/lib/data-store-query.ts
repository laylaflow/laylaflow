/**
 * Data Store "Query Rows" — multi-condition row matching.
 *
 * The `find` operation matches ONE column against ONE value. The `query`
 * operation matches a list of conditions (column + operator + value), so a
 * workflow can express things like
 *   status == "approved" && scheduled_at <= now()
 * — the ready-row pattern that pairs with a Schedule Trigger: query the rows
 * that are due, publish them, then update their status.
 *
 * Values may carry the `now()` token, which resolves to the current moment
 * as an ISO timestamp (ISO strings compare correctly as text, so `lte` works
 * without any date parsing). Pure logic only — the executor and the tests
 * share one implementation.
 */

export const DATA_STORE_QUERY_OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains'] as const
export type DataStoreQueryOp = typeof DATA_STORE_QUERY_OPS[number]

export interface DataStoreQueryCondition {
  column: string
  op: DataStoreQueryOp
  value: unknown
}

/** Resolve the `now()` token (and nothing else) at run time. */
export function resolveQueryValue(value: unknown, now: () => string = () => new Date().toISOString()): unknown {
  if (typeof value === 'string' && value.trim().toLowerCase() === 'now()') return now()
  return value
}

export interface ParsedQueryCondition {
  column: string
  op: DataStoreQueryOp
  value: unknown
}

export type ParseConditionsResult =
  | { ok: true; conditions: ParsedQueryCondition[] }
  | { ok: false; reason: string }

/** Validate and normalize the conditions the node carries in its data. */
export function parseQueryConditions(raw: unknown): ParseConditionsResult {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, reason: 'Add at least one condition, for example Status equals Approved.' }
  }
  const conditions: ParsedQueryCondition[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, reason: 'Each condition needs a column, an operator and a value.' }
    }
    const record = entry as Record<string, unknown>
    const column = typeof record.column === 'string' ? record.column.trim() : ''
    if (!column) return { ok: false, reason: 'Each condition needs a column name.' }
    const op = typeof record.op === 'string' && (DATA_STORE_QUERY_OPS as readonly string[]).includes(record.op)
      ? record.op as DataStoreQueryOp
      : null
    if (!op) return { ok: false, reason: `Condition on "${column}" needs an operator (${DATA_STORE_QUERY_OPS.join(', ')}).` }
    if (record.value === undefined || record.value === null || record.value === '') {
      return { ok: false, reason: `Condition on "${column}" needs a value (now() counts as the current time).` }
    }
    conditions.push({ column, op, value: record.value })
  }
  return { ok: true, conditions }
}

function compareValues(left: unknown, right: unknown): number | null {
  // Numbers compare numerically when both sides are numeric.
  if (typeof left === 'number' && typeof right === 'number') return left - right
  const leftNum = typeof left === 'string' && left.trim() !== '' ? Number(left) : NaN
  const rightNum = typeof right === 'string' && right.trim() !== '' ? Number(right) : NaN
  if (!Number.isNaN(leftNum) && !Number.isNaN(rightNum) && typeof left !== 'boolean' && typeof right !== 'boolean') {
    return leftNum - rightNum
  }
  // Everything else (including ISO timestamps) compares as text.
  const a = String(left ?? '')
  const b = String(right ?? '')
  return a < b ? -1 : a > b ? 1 : 0
}

/** Whether one row's value satisfies one condition. */
export function matchCondition(rowValue: Record<string, unknown>, condition: ParsedQueryCondition, now: () => string = () => new Date().toISOString()): boolean {
  const expected = resolveQueryValue(condition.value, now)
  const actual = rowValue[condition.column]
  if (condition.op === 'contains') {
    return String(actual ?? '').toLowerCase().includes(String(expected).toLowerCase())
  }
  if (condition.op === 'eq') return actual === expected || String(actual ?? '') === String(expected)
  if (condition.op === 'neq') return !(actual === expected || String(actual ?? '') === String(expected))
  const delta = compareValues(actual, expected)
  if (delta === null) return false
  if (condition.op === 'gt') return delta > 0
  if (condition.op === 'gte') return delta >= 0
  if (condition.op === 'lt') return delta < 0
  if (condition.op === 'lte') return delta <= 0
  return false
}

/** Whether a row's columns satisfy ALL conditions. */
export function matchRow(rowValue: Record<string, unknown>, conditions: readonly ParsedQueryCondition[], now: () => string = () => new Date().toISOString()): boolean {
  return conditions.every(condition => matchCondition(rowValue, condition, now))
}
