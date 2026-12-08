import { NextResponse } from 'next/server'
import { createHandlers, ok, notFound, badRequest, forbidden, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkDataStoreWritable } from '@/lib/plan-limits'
import {
  upsertStoreRow,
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

    // Accept either a single row ({ key, value }) or a batch ({ rows: [{key,value}, ...] }).
    const rawRows: Array<Record<string, unknown>> = Array.isArray(body.rows)
      ? (body.rows as Array<Record<string, unknown>>).filter((row) => row && typeof row === 'object' && !Array.isArray(row))
      : [{ key: body.key, value: body.value }]
    if (rawRows.length < 1) return badRequest('Nothing to write: provide { key, value } or { rows: [...] }')
    if (rawRows.length > 100) return badRequest('At most 100 rows can be written per request')

    const written: Array<{ key: string }> = []
    for (const entry of rawRows) {
      const keyCheck = validateRowKey(entry.key)
      if (!keyCheck.ok) return badRequest(keyCheck.reason)
      const valueCheck = validateRowValue(entry.value)
      if (!valueCheck.ok) return badRequest(`${keyCheck.key}: ${valueCheck.reason}`)
      const result = await upsertStoreRow(String(store.id), keyCheck.key, valueCheck.json)
      if (!result.ok) {
        const message = result.error?.message || 'Failed to write the data store row'
        const code = result.error?.code
        const status = code === 'STORE_FULL' || code === 'UNIQUE_VIOLATION' ? 409 : code === 'COLUMN_TYPE_INVALID' || code === 'VALUE_INVALID' ? 400 : 500
        log.error({ storeId: id, status }, 'Data store rows write failed')
        return NextResponse.json({ success: false, error: message }, { status })
      }
      written.push({ key: keyCheck.key })
    }
    return ok({ written })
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
