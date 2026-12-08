import { createHandlers, ok, notFound, badRequest, forbidden, serverError, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { autoDiagnoseEnabled } from '@/services/auto-diagnosis-sweep'

const MANAGERS = ['owner', 'admin']

const handlers = createHandlers({
  async GET(req, ctx, params) {
    if (!(await verifyOrgAccess(TABLES.organizations, params.id, ctx.orgId))) return notFound('Organization not found')
    const { data, error } = await supabaseAdmin.from(TABLES.organizations).select('settings').eq('id', ctx.orgId).maybeSingle()
    if (error) {
      requestLogger(req, ctx).error({ error }, 'Could not read the automatic diagnosis setting')
      return serverError('Could not read the setting')
    }
    return ok({ enabled: autoDiagnoseEnabled(data?.settings) })
  },

  /** Body: { enabled: boolean }. Turns automatic diagnosis of failed runs on or off. */
  async PUT(req, ctx, params) {
    if (!(await verifyOrgAccess(TABLES.organizations, params.id, ctx.orgId))) return notFound('Organization not found')
    if (!MANAGERS.includes(ctx.role)) return forbidden('Only owners and admins can change automatic diagnosis')
    let body: Record<string, unknown>
    try {
      body = JSON.parse(await req.text())
    } catch {
      return badRequest('Invalid JSON body')
    }
    if (!body || typeof body !== 'object' || typeof body.enabled !== 'boolean') return badRequest('enabled must be true or false')
    const { error } = await supabaseAdmin.rpc('set_org_auto_diagnose', { p_org_id: ctx.orgId, p_enabled: body.enabled })
    if (error) {
      requestLogger(req, ctx).error({ error }, 'Could not save the automatic diagnosis setting')
      return serverError('Could not save the setting')
    }
    return ok({ enabled: body.enabled })
  },
})

export const { GET, PUT } = handlers
