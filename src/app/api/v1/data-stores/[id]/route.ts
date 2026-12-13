import { createHandlers, ok, notFound, badRequest, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { listStoreRows } from '@/services/data-stores'
import { parseColumnDefinitions } from '@/lib/data-store-typed-columns'
import { validateKeyField } from '@/services/data-stores'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * GET    /api/v1/data-stores/:id      — store detail + its rows (bounded).
 * PATCH  /api/v1/data-stores/:id      — rename / edit description / set the key field (keyField; empty = "key").
 * DELETE /api/v1/data-stores/:id      — delete the store and all its rows.
 */
const handlers = createHandlers({
  async GET(req, ctx, params) {
    const id = params.id
    const { data: store, error: storeError } = await supabaseAdmin
      .from(TABLES.data_stores)
      .select('id, org_id, name, description, columns, ttl_days, key_field, created_by, created_at, updated_at')
      .eq('id', id)
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (storeError) return serverError('Failed to read the data store')
    if (!store) return notFound('Data store not found')

    const rows = await listStoreRows(String(store.id), { limit: 200 })
    return ok({ dataStore: store, rows })
  },

  async PATCH(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial
    const log = requestLogger(req, ctx)
    const id = params.id

    let body: Record<string, unknown>
    try {
      body = await readBoundedRequestJson(req, 16 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() }
    if (body.name !== undefined) {
      const { validateStoreName } = await import('@/services/data-stores')
      const nameCheck = validateStoreName(body.name)
      if (!nameCheck.ok) return badRequest(nameCheck.reason)
      updates.name = nameCheck.name
    }
    if (body.description !== undefined) {
      if (typeof body.description !== 'string') return badRequest('Description must be text')
      updates.description = body.description.slice(0, 500)
    }
    if (body.keyField !== undefined) {
      const keyFieldCheck = validateKeyField(body.keyField)
      if (!keyFieldCheck.ok) return badRequest(keyFieldCheck.reason)
      updates.key_field = keyFieldCheck.keyField
    }
    if (body.columns !== undefined) {
      const columnsCheck = parseColumnDefinitions(body.columns)
      if (!columnsCheck.ok) return badRequest(columnsCheck.reason)
      updates.columns = columnsCheck.columns
    }
    if (body.ttlDays !== undefined) {
      if (body.ttlDays === null || body.ttlDays === '') updates.ttl_days = null
      else {
        const ttl = Number(body.ttlDays)
        if (!Number.isInteger(ttl) || ttl < 1 || ttl > 365) return badRequest('Delete rows after must be a whole number of days from 1 to 365')
        updates.ttl_days = ttl
      }
    }
    if (updates.name === undefined && updates.description === undefined && updates.columns === undefined && updates.ttl_days === undefined && updates.key_field === undefined) {
      return badRequest('Nothing to update')
    }

    const { data, error } = await supabaseAdmin
      .from(TABLES.data_stores)
      .update(updates)
      .eq('id', id)
      .eq('org_id', ctx.orgId)
      .select('id, org_id, name, description, columns, ttl_days, key_field, created_at, updated_at')
      .single()
    if (error) {
      if (error.code === '23505') return badRequest('A data store with this name already exists')
      log.error({ error, storeId: id }, 'Failed to update data store')
      return serverError('Failed to update the data store')
    }
    return ok({ dataStore: data })
  },

  async DELETE(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)
    const id = params.id
    const { error } = await supabaseAdmin
      .from(TABLES.data_stores)
      .delete()
      .eq('id', id)
      .eq('org_id', ctx.orgId)
    if (error) {
      log.error({ error, storeId: id }, 'Failed to delete data store')
      return serverError('Failed to delete the data store')
    }
    return ok({ deleted: true })
  },
})

export const { GET, PATCH, DELETE } = handlers
