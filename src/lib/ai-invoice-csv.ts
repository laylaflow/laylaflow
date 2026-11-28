/** Strict, dependency-free parser for LaylaFlow's normalized provider invoice export.
 * This imports invoice facts; it never fabricates per-request actual costs.
 */
export interface AiInvoiceLine {
  provider: string
  invoice_id: string
  line_item_id: string
  request_id: string | null
  period_start: string
  period_end: string
  currency: 'USD'
  amount_microusd: number
  model: string | null
  usage_type: string | null
  quantity: number | null
  unit: string | null
  billing_category: 'usage' | 'credit' | 'refund' | 'tax' | 'fee' | 'adjustment' | 'discount'
  region: string | null
  tier: string | null
  rate_type: string | null
  description: string | null
  dimensions: Record<string, string | number | boolean | null>
}

export interface AiInvoiceParseResult { lines: AiInvoiceLine[]; errors: string[] }
const REQUIRED = ['provider', 'invoice_id', 'line_item_id', 'period_start', 'period_end', 'currency', 'amount_usd'] as const
const MAX_LINES = 5000
const MAX_FIELD = 200

function parseCsvRows(text: string): { rows: string[][]; errors: string[] } {
  const rows: string[][] = []
  const errors: string[] = []
  const addError = (message: string) => { if (errors.length < 20) errors.push(message) }
  let row: string[] = []
  let field = ''
  let quoted = false
  let afterQuote = false
  let atFieldStart = true

  const finishRow = () => {
    row.push(field)
    if (row.some(value => value.trim() !== '')) rows.push(row)
    row = []
    field = ''
    afterQuote = false
    atFieldStart = true
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (ch === '"') {
        quoted = false
        afterQuote = true
      } else {
        field += ch
      }
    } else if (afterQuote) {
      if (ch === ',') {
        row.push(field)
        field = ''
        afterQuote = false
        atFieldStart = true
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++
        finishRow()
      } else {
        addError(`Unexpected character after closing quote near character ${i + 1}`)
        // Continue parsing to collect useful diagnostics; any parser error rejects the file.
        field += ch
        afterQuote = false
        atFieldStart = false
      }
    } else if (ch === '"') {
      if (!atFieldStart || field.length > 0) {
        addError(`Unexpected quote inside an unquoted field near character ${i + 1}`)
      } else {
        quoted = true
      }
      atFieldStart = false
    } else if (ch === ',') {
      row.push(field)
      field = ''
      atFieldStart = true
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      finishRow()
    } else {
      field += ch
      if (ch !== ' ' && ch !== '\t') atFieldStart = false
    }

    if (rows.length > MAX_LINES + 1) {
      addError(`CSV exceeds ${MAX_LINES} data lines`)
      return { rows: [], errors }
    }
  }

  if (quoted) addError('CSV has an unterminated quoted field')
  if (field.length || row.length || afterQuote) finishRow()
  return { rows, errors }
}

function parseUsdMicrousd(raw: string): number | null {
  const value = raw.trim()
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d{1,6}))?$/.exec(value)
  if (!match) return null
  const whole = Number(match[2])
  const fraction = Number((match[3] || '').padEnd(6, '0'))
  if (!Number.isSafeInteger(whole) || whole > 1_000_000_000) return null
  const amount = whole * 1_000_000 + fraction
  if (!Number.isSafeInteger(amount)) return null
  return match[1] === '-' ? -amount : amount
}

function normalizePeriod(raw: string): string | null {
  const value = raw.trim()
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  const timestamp = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(value)
  if (!dateOnly && !timestamp) return null

  const parts = dateOnly
    ? { year: Number(dateOnly[1]), month: Number(dateOnly[2]), day: Number(dateOnly[3]), hour: 0, minute: 0, second: 0, millis: 0 }
    : { year: Number(timestamp![1]), month: Number(timestamp![2]), day: Number(timestamp![3]), hour: Number(timestamp![4]), minute: Number(timestamp![5]), second: Number(timestamp![6]), millis: Number((timestamp![7] || '').padEnd(3, '0')) }

  if (parts.year < 1 || parts.month < 1 || parts.month > 12 || parts.day < 1 || parts.day > 31 || parts.hour > 23 || parts.minute > 59 || parts.second > 59) return null
  // Validate the wall-clock calendar fields before applying a timezone offset.
  const wallClock = new Date(0)
  wallClock.setUTCFullYear(parts.year, parts.month - 1, parts.day)
  wallClock.setUTCHours(parts.hour, parts.minute, parts.second, parts.millis)
  if (wallClock.getUTCFullYear() !== parts.year || wallClock.getUTCMonth() !== parts.month - 1 || wallClock.getUTCDate() !== parts.day || wallClock.getUTCHours() !== parts.hour || wallClock.getUTCMinutes() !== parts.minute || wallClock.getUTCSeconds() !== parts.second || wallClock.getUTCMilliseconds() !== parts.millis) return null

  if (timestamp && timestamp[8] !== 'Z') {
    const offsetHour = Number(timestamp[8].slice(1, 3))
    const offsetMinute = Number(timestamp[8].slice(4, 6))
    if (offsetHour > 14 || offsetMinute > 59 || (offsetHour === 14 && offsetMinute !== 0)) return null
  }
  const date = new Date(dateOnly ? `${value}T00:00:00.000Z` : value)
  if (!Number.isFinite(date.getTime())) return null
  return date.toISOString()
}

export function parseAiInvoiceCsv(text: string): AiInvoiceParseResult {
  if (typeof text !== 'string' || !text.trim()) return { lines: [], errors: ['CSV content is empty'] }
  if (text.length > 2_000_000) return { lines: [], errors: ['CSV exceeds the 2 MB limit'] }
  const parsed = parseCsvRows(text.replace(/^\uFEFF/, ''))
  const errors = [...parsed.errors]
  if (errors.length) return { lines: [], errors: errors.slice(0, 20) }
  if (parsed.rows.length < 2) return { lines: [], errors: ['CSV must contain a header and at least one data row'] }
  const headers = parsed.rows[0].map(value => value.trim().toLowerCase())
  if (new Set(headers).size !== headers.length) return { lines: [], errors: ['CSV contains duplicate column names'] }
  const missing = REQUIRED.filter(name => !headers.includes(name))
  if (missing.length) return { lines: [], errors: [`Missing required columns: ${missing.join(', ')}`] }
  if (parsed.rows.length - 1 > MAX_LINES) return { lines: [], errors: [`CSV exceeds ${MAX_LINES} data lines`] }
  const index = (name: string) => headers.indexOf(name)
  const get = (cells: string[], name: string) => (cells[index(name)] ?? '').trim()
  const lines: AiInvoiceLine[] = []
  const seen = new Set<string>()
  for (let rowNo = 1; rowNo < parsed.rows.length; rowNo++) {
    const cells = parsed.rows[rowNo]
    if (cells.length !== headers.length) { errors.push(`Row ${rowNo + 1}: expected ${headers.length} columns, got ${cells.length}`); continue }
    const provider = get(cells, 'provider').toLowerCase()
    const invoiceId = get(cells, 'invoice_id')
    const lineItemId = get(cells, 'line_item_id')
    const requestId = get(cells, 'request_id') || null
    const start = normalizePeriod(get(cells, 'period_start'))
    const end = normalizePeriod(get(cells, 'period_end'))
    const currency = get(cells, 'currency').toUpperCase()
    const amount = parseUsdMicrousd(get(cells, 'amount_usd'))
    const model = get(cells, 'model') || null
    const usageType = get(cells, 'usage_type') || null
    const quantityRaw = get(cells, 'quantity')
    const quantity = quantityRaw ? Number(quantityRaw) : null
    const unit = get(cells, 'unit') || null
    const billingCategoryRaw = get(cells, 'billing_category') || 'usage'
    const billingCategories = new Set(['usage', 'credit', 'refund', 'tax', 'fee', 'adjustment', 'discount'])
    const region = get(cells, 'region') || null
    const tier = get(cells, 'tier') || null
    const rateType = get(cells, 'rate_type') || null
    const description = get(cells, 'description') || null
    const dimensionsRaw = get(cells, 'dimensions')
    let dimensions: Record<string, string | number | boolean | null> = {}
    const rowErrors: string[] = []
    if (dimensionsRaw) {
      if (dimensionsRaw.length > 4096) rowErrors.push('dimensions exceeds 4096 characters')
      else {
        try {
          const parsedDimensions: unknown = JSON.parse(dimensionsRaw)
          if (!parsedDimensions || typeof parsedDimensions !== 'object' || Array.isArray(parsedDimensions)) {
            rowErrors.push('dimensions must be a JSON object')
          } else {
            const entries = Object.entries(parsedDimensions as Record<string, unknown>)
            if (entries.length > 30 || entries.some(([key, value]) => !key.trim() || key.length > 80 || !(value === null || typeof value === 'string' && value.length <= 300 || typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean'))) {
              rowErrors.push('dimensions must contain at most 30 bounded primitive values')
            } else {
              dimensions = Object.fromEntries(entries) as Record<string, string | number | boolean | null>
            }
          }
        } catch { rowErrors.push('dimensions must be valid JSON') }
      }
    }
    if (!/^[a-z][a-z0-9_-]{1,39}$/.test(provider)) rowErrors.push('provider must be a 2–40 character provider key')
    if (!invoiceId || invoiceId.length > 120 || /[\u0000-\u001f\u007f]/.test(invoiceId)) rowErrors.push('invoice_id must contain 1–120 characters and no control characters')
    if (!lineItemId || lineItemId.length > 160 || /[\u0000-\u001f\u007f]/.test(lineItemId)) rowErrors.push('line_item_id must contain 1–160 characters and no control characters')
    if (requestId && (requestId.length > 200 || /[\u0000-\u001f\u007f]/.test(requestId))) rowErrors.push('request_id must be at most 200 characters and contain no control characters')
    if (!start || !end || new Date(end).getTime() <= new Date(start).getTime()) rowErrors.push('period_start/period_end must be valid and end after start')
    if (currency !== 'USD') rowErrors.push('Only USD invoices are accepted; convert using your accounting FX policy before import')
    if (amount === null) rowErrors.push('amount_usd must be a decimal with at most 6 fractional digits and magnitude ≤ 1,000,000,000')
    if (model && model.length > MAX_FIELD) rowErrors.push('model exceeds 200 characters')
    if (usageType && usageType.length > MAX_FIELD) rowErrors.push('usage_type exceeds 200 characters')
    if (unit && unit.length > 40) rowErrors.push('unit exceeds 40 characters')
    if (!billingCategories.has(billingCategoryRaw)) rowErrors.push('billing_category must be usage, credit, refund, tax, fee, adjustment, or discount')
    if (region && region.length > 80) rowErrors.push('region exceeds 80 characters')
    if (tier && tier.length > 120) rowErrors.push('tier exceeds 120 characters')
    if (rateType && rateType.length > 80) rowErrors.push('rate_type exceeds 80 characters')
    if (description && description.length > 500) rowErrors.push('description exceeds 500 characters')
    if (quantity !== null && (!Number.isFinite(quantity) || quantity < 0 || quantity > 9_000_000_000 || !/^\d+(?:\.\d{1,6})?$/.test(quantityRaw))) rowErrors.push('quantity must be a non-negative decimal with at most 6 fractional digits')
    const key = `${provider}\u0000${invoiceId}\u0000${lineItemId}`
    if (seen.has(key)) rowErrors.push('duplicate provider/invoice_id/line_item_id in this file')
    if (rowErrors.length) { errors.push(`Row ${rowNo + 1}: ${rowErrors.join('; ')}`); continue }
    seen.add(key)
    lines.push({ provider, invoice_id: invoiceId, line_item_id: lineItemId, request_id: requestId, period_start: start!, period_end: end!, currency: 'USD', amount_microusd: amount!, model, usage_type: usageType, quantity, unit, billing_category: billingCategoryRaw as AiInvoiceLine['billing_category'], region, tier, rate_type: rateType, description, dimensions })
  }
  if (errors.length) return { lines: [], errors: errors.slice(0, 20) }
  return { lines, errors: [] }
}

export const AI_INVOICE_CSV_TEMPLATE = 'provider,invoice_id,line_item_id,request_id,period_start,period_end,currency,amount_usd,model,usage_type,quantity,unit,billing_category,region,tier,rate_type,description,dimensions\nopenai,inv_example,line_001,req_example,2026-10-01,2026-11-01,USD,12.340000,gpt-4o-mini,input_tokens,1000000,tokens,usage,us-east-1,batch,negotiated,Example metered usage,"{""cache"":""none""}"\n'
