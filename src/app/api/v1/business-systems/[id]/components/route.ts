import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { getBusinessSystem, removeSystemComponent } from '@/services/business-systems'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * DELETE /api/v1/business-systems/{id}/components — remove a component.
 *
 * Body: { componentType: string, componentRef: string }
 * Owner/admin only.
 */
const handlers = createHandlers({
  async DELETE(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)
    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 4 * 1024) } catch { return badRequest('Invalid JSON body') }
    const componentType = typeof body.componentType === 'string' ? body.componentType : ''
    const componentRef = typeof body.componentRef === 'string' ? body.componentRef : ''
    if (!componentType || !componentRef) return badRequest('componentType and componentRef are required')
    const system = await getBusinessSystem(params.id, ctx.orgId)
    if (!system) return notFound('Business system not found')
    const removed = await removeSystemComponent(params.id, ctx.orgId, componentType, componentRef)
    if (!removed) return serverError('Failed to remove component')
    log.info({ systemId: params.id, componentType, componentRef }, 'System component removed')
    return ok({ removed: true })
  },
})

export const { DELETE } = handlers
