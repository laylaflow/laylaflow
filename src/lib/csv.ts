// Small RFC 4180 CSV reader and writer. Pure: no I/O, bounded by the caller's size limits.

export interface ParsedCsv { headers: string[]; rows: Array<Record<string, string>>; truncated: boolean }

/** Split CSV text into records of fields. Handles quotes, escaped quotes, CRLF and a leading BOM. */
export function parseCsvRecords(text: string, delimiter = ',', maxRecords = 50_000): { records: string[][]; truncated: boolean } {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const records: string[][] = []
  let field = ''
  let record: string[] = []
  let quoted = false
  let truncated = false
  const endRecord = () => {
    record.push(field)
    field = ''
    if (!(record.length === 1 && record[0] === '')) records.push(record)
    record = []
  }
  for (let index = 0; index < source.length; index++) {
    const char = source[index]
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') { field += '"'; index++ } else quoted = false
      } else field += char
      continue
    }
    if (char === '"' && field === '') quoted = true
    else if (char === delimiter) { record.push(field); field = '' }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index++
      endRecord()
      if (records.length >= maxRecords) { truncated = index < source.length - 1; return { records, truncated } }
    } else field += char
  }
  if (field !== '' || record.length > 0) endRecord()
  return { records, truncated }
}

/** CSV text to rows keyed by the header row. Blank or repeated headers are made unique. */
export function parseCsv(text: string, options: { delimiter?: string; hasHeader?: boolean; maxRows?: number } = {}): ParsedCsv {
  const { records, truncated } = parseCsvRecords(text, options.delimiter || ',', (options.maxRows ?? 50_000) + 1)
  if (records.length === 0) return { headers: [], rows: [], truncated: false }
  const hasHeader = options.hasHeader !== false
  const width = Math.max(...records.map(record => record.length))
  const rawHeaders = hasHeader ? records[0] : Array.from({ length: width }, (_, index) => `column_${index + 1}`)
  const seen = new Map<string, number>()
  const headers = Array.from({ length: width }, (_, index) => {
    const base = (rawHeaders[index] ?? '').trim() || `column_${index + 1}`
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    return count === 0 ? base : `${base}_${count + 1}`
  })
  const body = hasHeader ? records.slice(1) : records
  const limit = options.maxRows ?? 50_000
  const rows = body.slice(0, limit).map(record => Object.fromEntries(headers.map((header, index) => [header, record[index] ?? ''])))
  return { headers, rows, truncated: truncated || body.length > limit }
}

const NEEDS_QUOTES = /[",\r\n]/
/** A value as one CSV field. A leading = + - @ is prefixed so a spreadsheet will not run it as a formula. */
export function csvField(value: unknown, delimiter = ',', protectFormulas = true): string {
  let text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)
  if (protectFormulas && /^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`
  return NEEDS_QUOTES.test(text) || text.includes(delimiter) ? `"${text.replace(/"/g, '""')}"` : text
}

/** Rows (objects) to CSV text. Columns are the given headers, or the union of all keys in order of appearance. */
export function toCsv(rows: Array<Record<string, unknown>>, options: { headers?: string[]; delimiter?: string; protectFormulas?: boolean } = {}): string {
  const protect = options.protectFormulas !== false
  const delimiter = options.delimiter || ','
  const headers = options.headers && options.headers.length ? options.headers : (() => {
    const keys: string[] = []
    const known = new Set<string>()
    for (const row of rows) for (const key of Object.keys(row)) if (!known.has(key)) { known.add(key); keys.push(key) }
    return keys
  })()
  const lines = [headers.map(header => csvField(header, delimiter, protect)).join(delimiter)]
  for (const row of rows) lines.push(headers.map(header => csvField(row[header], delimiter, protect)).join(delimiter))
  return `${lines.join('\r\n')}\r\n`
}
