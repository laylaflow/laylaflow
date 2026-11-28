import { createHandlers, ok, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { getOfficeTemplateByToken, OfficeTemplateError } from '@/services/office-template'

const handlers = createHandlers({
  async GET(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin', 'member'])
    if (denied) return denied
    const token = String(params.token || '').trim().toLowerCase()
    if (!/^[0-9a-f]{32}$/.test(token)) return notFound('Office template not found')
    try {
      const template = await getOfficeTemplateByToken(ctx.orgId, token)
      if (!template) return notFound('No office template matches this link in your organization')
      return ok({
        template: {
          id: template.id,
          name: template.name,
          description: template.description,
          createdAt: template.createdAt,
          roles: (Array.isArray(template.payload?.roles) ? template.payload.roles : []).map(role => ({
            name: role.name, roleType: role.roleType, departmentName: role.departmentName ?? null,
          })),
          departmentNames: (Array.isArray(template.payload?.departments) ? template.payload.departments : []).map(department => department.name),
          nodeCount: Array.isArray(template.payload?.workflow?.definition?.nodes) ? template.payload.workflow.definition.nodes.length : 0,
          shareToken: template.shareToken,
        },
      })
    } catch (error) {
      if (error instanceof OfficeTemplateError && error.code === 'NOT_FOUND') return notFound(error.message)
      log.error({ error, orgId: ctx.orgId }, 'Office template lookup failed')
      return serverError('Could not load the office template')
    }
  },
})
export const { GET } = handlers
