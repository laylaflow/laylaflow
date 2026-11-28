import { createHandlers, ok, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { writeDomainAuditEvent, AUDIT_ACTIONS, AUDIT_RESOURCES } from '@/services/audit-domain-events'
import { supabaseAdmin, TABLES } from '@/lib/db'

export const { DELETE } = createHandlers({
  async DELETE(req, ctx, params) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const id = params.id
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id || '')) return notFound('Service token not found')
    const { data, error } = await supabaseAdmin.from(TABLES.api_tokens)
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', id).eq('org_id', ctx.orgId).is('revoked_at', null)
      .select('id').maybeSingle()
    if (error) return serverError('Could not revoke service token')
    if (!data) return notFound('Active service token not found')
    await writeDomainAuditEvent(req, ctx, AUDIT_ACTIONS.API_TOKEN_REVOKED, AUDIT_RESOURCES.API_TOKEN, id)
    return ok({ id, revoked: true })
  },
})
