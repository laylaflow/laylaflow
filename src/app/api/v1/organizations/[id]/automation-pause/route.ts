import { createHandlers, ok, notFound, badRequest, forbidden, serverError, verifyOrgAccess } from '@/lib/api-handler'
import { TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { getAutomationPauseState, pauseOrgAutomation, resumeOrgAutomation } from '@/services/org-automation-pause'
import { readBoundedOptionalRequestJson } from '@/services/http-utils'

const MANAGERS = ['owner', 'admin']

const handlers = createHandlers({
  maxBodyBytes: 4 * 1024,
  async GET(_req, ctx, params) {
    if (!(await verifyOrgAccess(TABLES.organizations, params.id, ctx.orgId))) return notFound('Organization not found')
    try {
      return ok(await getAutomationPauseState(ctx.orgId))
    } catch (error) {
      requestLogger(_req, ctx).error({ error }, 'Could not read the automation pause state')
      return serverError('Could not read the automation state')
    }
  },

  /** Emergency stop. Body: { reason?: string, cancelActive?: boolean }. */
  async POST(req, ctx, params) {
    if (!(await verifyOrgAccess(TABLES.organizations, params.id, ctx.orgId))) return notFound('Organization not found')
    if (!MANAGERS.includes(ctx.role)) return forbidden('Only owners and admins can pause automation')
    let body: Record<string, unknown>
    try {
      body = await readBoundedOptionalRequestJson(req, 4 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return badRequest('Body must be an object')
    if (body.cancelActive !== undefined && typeof body.cancelActive !== 'boolean') return badRequest('cancelActive must be true or false')
    try {
      return ok(await pauseOrgAutomation(ctx.orgId, ctx.userId, { reason: body.reason, cancelActive: body.cancelActive === true }))
    } catch (error) {
      requestLogger(req, ctx).error({ error }, 'Could not pause automation')
      return serverError('Could not pause automation')
    }
  },

  async DELETE(req, ctx, params) {
    if (!(await verifyOrgAccess(TABLES.organizations, params.id, ctx.orgId))) return notFound('Organization not found')
    if (!MANAGERS.includes(ctx.role)) return forbidden('Only owners and admins can resume automation')
    try {
      return ok(await resumeOrgAutomation(ctx.orgId))
    } catch (error) {
      requestLogger(req, ctx).error({ error }, 'Could not resume automation')
      return serverError('Could not resume automation')
    }
  },
})

export const { GET, POST, DELETE } = handlers
