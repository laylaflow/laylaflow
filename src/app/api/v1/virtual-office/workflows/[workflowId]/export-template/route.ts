import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { exportOfficeTemplate, OfficeTemplateError } from '@/services/office-template'

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const log = requestLogger(req, ctx)
    if (ctx.apiTokenId) return forbidden('Saving office templates requires an interactive user session')
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: unknown = {}
    try { body = await req.json() } catch { body = {} }
    const payload = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
    const name = typeof payload.name === 'string' ? payload.name.trim() : ''
    const description = typeof payload.description === 'string' ? payload.description.trim() : ''

    try {
      const template = await exportOfficeTemplate({
        orgId: ctx.orgId,
        userId: ctx.userId,
        workflowId: params.workflowId,
        name: name || undefined,
        description: description || undefined,
      })
      return ok({
        templateId: template.id,
        name: template.name,
        description: template.description,
        shareToken: template.shareToken,
        roleCount: template.payload.roles.length,
        departmentCount: template.payload.departments.length,
      })
    } catch (error) {
      if (error instanceof OfficeTemplateError) {
        if (error.code === 'NOT_FOUND') return notFound(error.message)
        if (error.code === 'INVALID_PAYLOAD' || error.code === 'TOO_LARGE') return badRequest(error.message)
        log.error({ error, orgId: ctx.orgId, workflowId: params.workflowId }, 'Office template export failed')
        return serverError(error.message)
      }
      log.error({ error, orgId: ctx.orgId, workflowId: params.workflowId }, 'Office template export failed')
      return serverError('Could not save the office template')
    }
  },
})
export const { POST } = handlers
