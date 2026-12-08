import { createHandlers, ok, badRequest, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { getBusinessSystem, updateBusinessSystem, deleteBusinessSystem, listSystemComponents, addSystemComponent, removeSystemComponent, getSystemHealthSummary, type ComponentType } from '@/services/business-systems'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

const VALID_TYPES = new Set<ComponentType>(['workflow', 'agent_role', 'data_store', 'credential', 'webhook', 'form', 'knowledge_base', 'note'])

/**
 * GET    /api/v1/business-systems/{id} — get one system + its components + health.
 * PATCH  /api/v1/business-systems/{id} — update system fields.
 * DELETE /api/v1/business-systems/{id} — delete system + components.
 * POST   /api/v1/business-systems/{id}/components — add a component.
 * DELETE /api/v1/business-systems/{id}/components — remove a component (body: {componentType, componentRef}).
 *
 * Member+ for GET; owner/admin for POST/PATCH/DELETE.
 */
const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const system = await getBusinessSystem(params.id, ctx.orgId)
    if (!system) return notFound('Business system not found')
    const [components, health] = await Promise.all([
      listSystemComponents(params.id, ctx.orgId),
      getSystemHealthSummary(params.id, ctx.orgId),
    ])
    return ok({ ...system, components, health })
  },

  async PATCH(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)
    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 64 * 1024) } catch { return badRequest('Invalid JSON body') }
    const system = await updateBusinessSystem({
      id: params.id, orgId: ctx.orgId,
      name: typeof body.name === 'string' ? body.name : undefined,
      description: typeof body.description === 'string' ? body.description : undefined,
      department: typeof body.department === 'string' ? body.department : undefined,
      canvas: body.canvas && typeof body.canvas === 'object' ? body.canvas as { nodes: unknown[]; edges: unknown[] } : undefined,
      status: body.status === 'archived' ? 'archived' : body.status === 'active' ? 'active' : undefined,
      estimatedHoursSaved: typeof body.estimatedHoursSaved === 'number' ? body.estimatedHoursSaved : undefined,
      monthlyCost: typeof body.monthlyCost === 'number' ? body.monthlyCost : undefined,
    })
    if (!system) return serverError('Failed to update business system')
    log.info({ systemId: params.id }, 'Business system updated')
    return ok(system)
  },

  async DELETE(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const existing = await getBusinessSystem(params.id, ctx.orgId)
    if (!existing) return notFound('Business system not found')
    const deleted = await deleteBusinessSystem(params.id, ctx.orgId)
    if (!deleted) return serverError('Failed to delete business system')
    return ok({ deleted: true })
  },

  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)
    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 16 * 1024) } catch { return badRequest('Invalid JSON body') }
    const componentType = typeof body.componentType === 'string' ? body.componentType : ''
    const componentRef = typeof body.componentRef === 'string' ? body.componentRef : ''
    if (!VALID_TYPES.has(componentType as ComponentType)) return badRequest('componentType must be one of: workflow, agent_role, data_store, credential, webhook, form, knowledge_base, note')
    if (!componentRef || componentRef.length > 200) return badRequest('componentRef is required (1-200 characters)')
    const system = await getBusinessSystem(params.id, ctx.orgId)
    if (!system) return notFound('Business system not found')
    const component = await addSystemComponent({
      systemId: params.id, orgId: ctx.orgId,
      componentType: componentType as ComponentType, componentRef,
      label: typeof body.label === 'string' ? body.label : '',
      positionX: typeof body.positionX === 'number' ? body.positionX : undefined,
      positionY: typeof body.positionY === 'number' ? body.positionY : undefined,
      metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata as Record<string, unknown> : undefined,
    })
    if (!component) return serverError('Failed to add component')
    log.info({ systemId: params.id, componentType, componentRef }, 'System component added')
    return ok(component)
  },
})

export const { GET, PATCH, DELETE, POST } = handlers
