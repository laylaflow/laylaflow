import { createHandlers, ok, notFound, badRequest, serverError, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { loadFreshCredentialData } from '@/services/integration-manager'
import { listLeadFormsForCredential } from '@/services/lead-forms'

/**
 * GET /api/v1/credentials/:id/lead-forms
 * The lead forms of the Facebook Page behind a Lead Ads connection, for the trigger's form picker.
 * Only ids, names and status leave the server; the Page token never does.
 */
const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const credential = await verifyOrgAccess(TABLES.credentials, params.id, ctx.orgId)
    if (!credential) return notFound('Connection not found')
    if (credential.integration_id !== 'facebook_lead_ads') return badRequest('This connection is not a Facebook Lead Ads connection')

    const { data: secretRow, error } = await supabaseAdmin
      .from(TABLES.credentials)
      .select('id, auth_type, encrypted_data')
      .eq('id', params.id)
      .eq('project_id', credential.project_id as string)
      .maybeSingle()
    if (error || !secretRow) return notFound('Connection not found')

    const fresh = await loadFreshCredentialData(secretRow, 'facebook_lead_ads')
    if (!fresh.ok) return badRequest(fresh.error)

    const result = await listLeadFormsForCredential(fresh.data)
    if (!result.ok) {
      logger.warn({ credentialId: params.id, code: result.code }, 'Could not list Facebook lead forms')
      return result.code === 'INVALID_INPUT' ? badRequest(result.error) : serverError(result.error)
    }
    const response = ok({ forms: result.forms, pageId: result.pageId, pageName: result.pageName })
    response.headers.set('Cache-Control', 'no-store, private')
    return response
  },
})

export const { GET } = handlers
