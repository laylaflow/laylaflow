import { createHandlers, ok, forbidden, serverError, requireOrgRole } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { listOfficeTemplates, OfficeTemplateError } from '@/services/office-template'

const handlers = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    try {
      const templates = await listOfficeTemplates(ctx.orgId)
      return ok({
        templates: templates.map(template => ({
          id: template.id,
          name: template.name,
          description: template.description,
          shareToken: template.shareToken,
          createdAt: template.createdAt,
          roleCount: Array.isArray(template.payload?.roles) ? template.payload.roles.length : 0,
          departmentCount: Array.isArray(template.payload?.departments) ? template.payload.departments.length : 0,
          nodeCount: Array.isArray(template.payload?.workflow?.definition?.nodes) ? template.payload.workflow.definition.nodes.length : 0,
        })),
      })
    } catch (error) {
      if (error instanceof OfficeTemplateError) return serverError(error.message)
      log.error({ error, orgId: ctx.orgId }, 'Office template listing failed')
      return serverError('Could not list office templates')
    }
  },
})
export const { GET } = handlers
