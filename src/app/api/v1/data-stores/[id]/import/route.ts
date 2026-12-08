import { NextResponse } from 'next/server'
import { createHandlers, notFound, badRequest, forbidden, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkDataStoreWritable } from '@/lib/plan-limits'
import { upsertStoreRow, validateRowKey, validateRowValue, newRowKey } from '@/services/data-stores'
import { parseCsv } from '@/lib/csv'
import { readBoundedRequestJson } from '@/services/http-utils'

const MAX_IMPORT_ROWS = 1000
const MAX_REPORTED_PROBLEMS = 20

/**
 * POST /api/v1/data-stores/:id/import — body { csv, keyColumn?, delimiter? }. Each CSV row becomes a
 * data store row (typed columns convert the text, unique columns and the row cap still apply).
 * A bad row is reported and skipped; the rest are saved. With keyColumn, importing the same file
 * again updates rows instead of duplicating them.
 */
const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    const { data: store, error } = await supabaseAdmin
      .from(TABLES.data_stores).select('id').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (error) return serverError('Failed to read the data store')
    if (!store) return notFound('Data store not found')
    const writable = await checkDataStoreWritable(ctx.orgId, String(store.id))
    if (!writable.allowed) return forbidden(writable.reason ?? 'This data store is read only on your plan')

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 2 * 1024 * 1024) } catch { return badRequest('Invalid or oversized JSON body (2 MB at most)') }
    if (typeof body.csv !== 'string' || !body.csv.trim()) return badRequest('Provide the CSV text as { "csv": "..." }')
    const delimiter = body.delimiter === 'tab' ? '\t' : body.delimiter === 'semicolon' ? ';' : ','
    const parsed = parseCsv(body.csv, { delimiter, hasHeader: true, maxRows: MAX_IMPORT_ROWS })
    if (parsed.rows.length === 0) return badRequest('The CSV has no rows under its header line')
    const keyColumn = typeof body.keyColumn === 'string' && body.keyColumn ? body.keyColumn : ''
    if (keyColumn && !parsed.headers.includes(keyColumn)) return badRequest(`The CSV has no "${keyColumn}" column to use as the row key`)

    let imported = 0
    const problems: Array<{ row: number; message: string }> = []
    for (let index = 0; index < parsed.rows.length; index++) {
      const record = parsed.rows[index]
      const rawKey = keyColumn ? record[keyColumn] : newRowKey(Date.now(), Math.random())
      const keyCheck = validateRowKey(rawKey)
      const fields = keyColumn ? Object.fromEntries(Object.entries(record).filter(([name]) => name !== keyColumn)) : record
      const valueCheck = validateRowValue(fields)
      const reason = !keyCheck.ok ? keyCheck.reason : !valueCheck.ok ? valueCheck.reason : ''
      if (reason || !keyCheck.ok || !valueCheck.ok) { if (problems.length < MAX_REPORTED_PROBLEMS) problems.push({ row: index + 2, message: reason }); continue }
      const result = await upsertStoreRow(String(store.id), keyCheck.key, valueCheck.json)
      if (result.ok) { imported++; continue }
      if (problems.length < MAX_REPORTED_PROBLEMS) problems.push({ row: index + 2, message: result.error?.message || 'Could not save this row' })
      if (result.error?.code === 'STORE_FULL') break
    }
    const skipped = parsed.rows.length - imported
    return NextResponse.json({ success: true, data: { imported, skipped, truncated: parsed.truncated, problems } }, { status: 200 })
  },
})

export const { POST } = handlers
