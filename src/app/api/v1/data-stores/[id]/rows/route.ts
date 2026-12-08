import { NextResponse } from 'next/server'
import { createHandlers, ok, notFound, badRequest, forbidden, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkDataStoreWritable } from '@/lib/plan-limits'
import {
  upsertStoreRows,
  deleteStoreRows,
  listStoreRows,
  validateRowKey,
  validateRowValue,
} from '@/services/data-stores'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * GET    /api/v1/data-stores/:id/rows?prefix=&limit= — bounded row listing.
 * PUT    /api/v1/data-stores/:id/rows                — upsert rows by key (one or many).
 * DELETE /api/v1/data-stores/:id/rows                — delete rows by key(s).
 *
 * The org scope is verified on the parent store before any row operation:
 * rows are addressed through the store, so a wrong store id fails closed.
 */
const handlers = createHandlers({
  async GET(req, ctx, params) {
    const id = params.id
    const { data: store, error: storeError } = await supabaseAdmin
      .from(TABLES.data_stores)
      .select('id')
      .eq('id', id)
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (storeError) return serverError('Failed to read the data store')
    if (!store) return notFound('Data store not found')

    const url = new URL(req.url)
    const prefix = (url.searchParams.get('prefix') || '').slice(0, 200)
    const limit = Number(url.searchParams.get('limit') || 100)
    const rows = await listStoreRows(String(store.id), { prefix: prefix || undefined, limit })
    return ok({ rows })
  },

  async PUT(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    const log = requestLogger(req, ctx)
    const id = params.id

    const { data: store, error: storeError } = await supabaseAdmin
      .from(TABLES.data_stores)
      .select('id')
      .eq('id', id)
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (storeError) return serverError('Failed to read the data store')
    if (!store) return notFound('Data store not found')

    const writable = await checkDataStoreWritable(ctx.orgId, String(store.id))
    if (!writable.allowed) return forbidden(writable.reason ?? 'This data store is read only on your plan')

    let body: Record<string, unknown>
    try {
      body = await readBoundedRequestJson(req, 256 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }

    // Validate the entire request before a single row is written.
    const rawRows: unknown[] = Array.isArray(body.rows)
      ? body.rows
      : [{ key: body.key, value: body.value }]
    if (rawRows.length < 1) return badRequest('Nothing to write: provide { key, value } or { rows: [...] }')
    if (rawRows.length > 100) return badRequest('At most 100 rows can be written per request')

    const rows: Array<{ key: string; value: unknown }> = []
    const seenKeys = new Set<string>()
    for (const raw of rawRows) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return badRequest('Every row must be an object containing key and value')
      const entry = raw as Record<string, unknown>
      const keyCheck = validateRowKey(entry.key)
      if (!keyCheck.ok) return badRequest(keyCheck.reason)
      if (seenKeys.has(keyCheck.key)) return badRequest('Each row key may appear only once in a batch')
      seenKeys.add(keyCheck.key)
      const valueCheck = validateRowValue(entry.value)
      if (!valueCheck.ok) return badRequest(`${keyCheck.key}: ${valueCheck.reason}`)
      rows.push({ key: keyCheck.key, value: JSON.parse(valueCheck.json) })
    }

    const result = await upsertStoreRows(String(store.id), rows)
    if (!result.ok) {
      const message = result.error?.message || 'Failed to write the data store rows'
      const code = result.error?.code
      const status = code === 'STORE_FULL' || code === 'UNIQUE_VIOLATION' ? 409
        : code === 'COLUMN_TYPE_INVALID' || code === 'VALUE_INVALID' || code === 'INVALID_BATCH' || code === 'INVALID_KEY' || code === 'DUPLICATE_KEY' ? 400
          : code === 'STORE_NOT_FOUND' ? 404 : 500
      log.error({ storeId: id, status, rowCount: rows.length }, 'Data store batch write failed')
      return NextResponse.json({ success: false, error: message }, { status })
    }
    return ok({ written: rows.map(row => ({ key: row.key })) })
  },

  async DELETE(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    const log = requestLogger(req, ctx)
    const id = params.id

    const { data: store, error: storeError } = await supabaseAdmin
      .from(TABLES.data_stores)
      .select('id')
      .eq('id', id)
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (storeError) return serverError('Failed to read the data store')
    if (!store) return notFound('Data store not found')

    let body: Record<string, unknown>
    try {
      body = await readBoundedRequestJson(req, 64 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }
    const rawKeys: unknown[] = Array.isArray(body.keys)
      ? (body.keys as unknown[]).slice(0, 100)
      : [body.key]
    const keys: string[] = []
    for (const rawKey of rawKeys) {
      const keyCheck = validateRowKey(rawKey)
      if (!keyCheck.ok) return badRequest(keyCheck.reason)
      keys.push(keyCheck.key)
    }
    if (keys.length === 0) return badRequest('Nothing to delete: provide key or keys')
    const deleted = await deleteStoreRows(String(store.id), keys)
    log.info({ storeId: id, deleted }, 'Data store rows deleted')
    return ok({ deleted })
  },
})

export const { GET, PUT, DELETE } = handlers
