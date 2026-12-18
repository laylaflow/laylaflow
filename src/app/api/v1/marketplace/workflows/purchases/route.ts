import { createHandlers, ok } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { parsePagination, paginatedResponse } from '@/lib/api-handler'

/**
 * GET /api/v1/marketplace/workflows/purchases — the calling organization's
 * licenses (buyer view), newest first, with the listing title and slug for
 * the "My purchases" screen.
 */
export const { GET } = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const { page, pageSize } = parsePagination(req)
    const { data, error, count } = await supabaseAdmin
      .from(TABLES.marketplace_purchases)
      .select('id, listing_id, version_id, provider_reference, payment_provider, gross_amount, currency, status, installed_workflow_id, installed_project_id, installed_at, completed_at, refunded_at, created_at, workflow_marketplace_listings!inner(slug, title, category)', { count: 'exact' })
      .eq('buyer_org_id', ctx.orgId)
      .order('created_at', { ascending: false })
      .range((page - 1) * pageSize, page * pageSize - 1)
    if (error) {
      log.error({ err: error }, 'Marketplace purchases query failed')
      return ok({ data: [], pagination: paginatedResponse([], page, pageSize, 0).pagination })
    }
    const rows = (data ?? []) as Array<Record<string, unknown>>
    return ok(paginatedResponse(rows, page, pageSize, count ?? 0))
  },
})
