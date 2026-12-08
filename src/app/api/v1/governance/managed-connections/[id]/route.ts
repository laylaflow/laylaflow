import { createHandlers, notFound, ok, requireOrgRole, serverError, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { invalidateManagedConnectionsCache } from '@/services/managed-connections'

/**
 * DELETE /api/v1/governance/managed-connections/{id} — remove one designation,
 * unlocking the app again. Owner/admin only. verifyOrgAccess gates the row by
 * the caller's org (the table carries org_id directly) and every follow-up
 * query re-pins org_id — an id alone can never cross the tenant boundary.
 */

const handlers = createHandlers({
  async DELETE(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    const id = params.id
    const resource = await verifyOrgAccess(TABLES.org_managed_connections, id, ctx.orgId)
    if (!resource) return notFound('Managed connection designation not found')

    const { error } = await supabaseAdmin
      .from(TABLES.org_managed_connections)
      .delete()
      .eq('id', id)
      .eq('org_id', ctx.orgId)
    if (error) {
      log.error({ error }, 'Failed to delete managed connection designation')
      return serverError('Failed to delete the managed connection designation')
    }

    invalidateManagedConnectionsCache(ctx.orgId)
    log.info({ designationId: id }, 'Managed connection designation removed')
    return ok({ deleted: true, id })
  },
})

export const { DELETE } = handlers
