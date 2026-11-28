import { createHandlers, ok, badRequest, forbidden, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { requestLogger } from '@/lib/logger'
import { installOfficeTemplate, getOfficeTemplateByToken, OfficeTemplateError } from '@/services/office-template'

const handlers = createHandlers({
  async POST(req, ctx) {
    const log = requestLogger(req, ctx)
    if (ctx.apiTokenId) return forbidden('Installing office templates requires an interactive user session')
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    const shareToken = body && typeof body === 'object' && !Array.isArray(body)
      ? String((body as Record<string, unknown>).shareToken || '').trim().toLowerCase()
      : ''
    if (!/^[0-9a-f]{32}$/.test(shareToken)) return badRequest('shareToken must be the 32-character template link code')

    try {
      const template = await getOfficeTemplateByToken(ctx.orgId, shareToken)
      if (!template) return notFound('No office template matches this link in your organization')
      const result = await installOfficeTemplate({ orgId: ctx.orgId, userId: ctx.userId, templateId: template.id })
      return ok({ workflowId: result.workflowId, templateId: template.id, name: template.name })
    } catch (error) {
      if (error instanceof OfficeTemplateError) {
        if (error.code === 'NOT_FOUND') return notFound(error.message)
        if (error.code === 'INVALID_PAYLOAD') return badRequest(error.message)
        log.error({ error, orgId: ctx.orgId }, 'Office template install failed')
        return serverError(error.message)
      }
      log.error({ error, orgId: ctx.orgId }, 'Office template install failed')
      return serverError('Could not install the office template')
    }
  },
})
export const { POST } = handlers
