import { NextResponse } from 'next/server'
import { createHandlers, ok, badRequest, serverError, requireOrgRole, parseValidatedPagination } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { checkDataStoreLimit } from '@/lib/plan-limits'
import { validateStoreName, DATA_STORE_MAX_STORES_HARD_CAP } from '@/services/data-stores'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * GET  /api/v1/data-stores   — list the organization's data stores with row counts.
 * POST /api/v1/data-stores   — create a store (plan-gated, owner/admin/member).
 */
const handlers = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const paginationResult = parseValidatedPagination(req, ['name', 'created_at', 'updated_at'])
    if ('error' in paginationResult) return badRequest(paginationResult.error)
    const pagination = paginationResult.data
    const page = pagination.page
    const pageSize = pagination.limit

    const { data: stores, count, error } = await supabaseAdmin
      .from(TABLES.data_stores)
      .select('id, org_id, name, description, created_by, created_at, updated_at, data_store_rows(count)', { count: 'exact' })
      .eq('org_id', ctx.orgId)
      .order(pagination.sortBy, { ascending: pagination.sort === 'asc' })
      .range((page - 1) * pageSize, page * pageSize - 1)
    if (error) {
      log.error({ error, orgId: ctx.orgId }, 'Failed to list data stores')
      return serverError('Failed to list data stores')
    }

    const items = (stores || []).map((store: Record<string, unknown>) => {
      const rowsAggregate = Array.isArray(store.data_store_rows) ? store.data_store_rows as Array<{ count: number }> : []
      const { data_store_rows: _rows, ...rest } = store
      return { ...rest, rowCount: rowsAggregate[0]?.count ?? 0 }
    })
    return ok({ dataStores: items, page, pageSize, total: count ?? items.length })
  },

  async POST(req, ctx) {
    const log = requestLogger(req, ctx)
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial

    let body: Record<string, unknown>
    try {
      body = await readBoundedRequestJson(req, 16 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }

    const nameCheck = validateStoreName(body.name)
    if (!nameCheck.ok) return badRequest(nameCheck.reason)
    const description = typeof body.description === 'string' ? body.description.slice(0, 500) : ''

    // Plan gate first (cheap), then the hard cap (defense in depth against a
    // mis-billed org: no plan ever grants more than the hard cap).
    const planCheck = await checkDataStoreLimit(ctx.orgId)
    if (!planCheck.allowed) return NextResponse.json({ success: false, error: planCheck.reason ?? 'Plan limit reached' }, { status: 402 })
    const { count } = await supabaseAdmin
      .from(TABLES.data_stores)
      .select('id', { count: 'exact', head: true })
      .eq('org_id', ctx.orgId)
    if ((count ?? 0) >= DATA_STORE_MAX_STORES_HARD_CAP) {
      return badRequest(`An organization can have at most ${DATA_STORE_MAX_STORES_HARD_CAP} data stores`)
    }

    const { data, error } = await supabaseAdmin
      .from(TABLES.data_stores)
      .insert({ org_id: ctx.orgId, name: nameCheck.name, description, created_by: ctx.userId || null })
      .select('id, org_id, name, description, created_at, updated_at')
      .single()
    if (error) {
      if (error.code === '23505') return badRequest('A data store with this name already exists')
      log.error({ error, orgId: ctx.orgId }, 'Failed to create data store')
      return serverError('Failed to create the data store')
    }
    log.info({ storeId: data?.id, orgId: ctx.orgId }, 'Data store created')
    return ok({ dataStore: data })
  },
})

export const { GET, POST } = handlers
