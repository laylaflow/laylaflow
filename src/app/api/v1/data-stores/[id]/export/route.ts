import { NextResponse } from 'next/server'
import { createHandlers, notFound, serverError } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { listAllStoreRows } from '@/services/data-stores'
import { readStoreColumns } from '@/lib/data-store-typed-columns'
import { toCsv } from '@/lib/csv'
import { gridColumns, isTableValue, sortRowsForGrid } from '@/lib/table-grid'

/**
 * GET /api/v1/data-stores/:id/export — every row as a CSV file (a "key" column, then the store's
 * columns). Cells that start with = + - @ are escaped so a spreadsheet cannot run them as formulas.
 */
const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const { data: store, error } = await supabaseAdmin
      .from(TABLES.data_stores).select('id, name, columns').eq('id', params.id).eq('org_id', ctx.orgId).maybeSingle()
    if (error) return serverError('Failed to read the data store')
    if (!store) return notFound('Data store not found')

    const rows = sortRowsForGrid(await listAllStoreRows(String(store.id)))
    const declared = readStoreColumns((store as { columns?: unknown }).columns).map(column => column.name)
    const headers = ['key', ...gridColumns(rows, declared, 60).filter(name => name !== 'key')]
    const records = rows.map(row => ({ key: row.key, ...(isTableValue(row.value) ? row.value : { value: row.value }) }))
    if (rows.some(row => !isTableValue(row.value)) && !headers.includes('value')) headers.push('value')
    const csv = toCsv(records as Array<Record<string, unknown>>, { headers })
    const fileName = `${String(store.name).replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 80) || 'data-store'}.csv`
    return new NextResponse(csv, {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${fileName.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
      },
    })
  },
})

export const { GET } = handlers
