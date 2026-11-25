/**
 * Column names for a table-style data store, read from the rows it already holds.
 * Used by the canvas to offer "pick a column" lists instead of asking people to type names.
 */
export function columnsFromRows(rows: Array<{ value?: unknown }>, max = 30): string[] {
  const seen: string[] = []
  for (const row of rows) {
    const value = row?.value
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    for (const name of Object.keys(value as Record<string, unknown>)) {
      if (!seen.includes(name)) seen.push(name)
      if (seen.length >= max) return seen
    }
  }
  return seen
}

/** A starting JSON object with one empty entry per column, for the "Add row" and "Update row" fields. */
export function columnTemplate(columns: string[]): string {
  return JSON.stringify(Object.fromEntries(columns.map((name) => [name, ''])), null, 2)
}
