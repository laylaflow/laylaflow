import { createHandlers, ok, created, notFound, forbidden, serverError, verifyOrgAccess } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { writeDomainAuditEvent, AUDIT_RESOURCES } from '@/services/audit-domain-events'
import { generateScimToken } from '@/services/scim'

const MANAGERS = ['owner', 'admin']

/** Owners and admins manage the organization's single SCIM token. The token itself is shown once, when it is created. */
const handlers = createHandlers({
  maxBodyBytes: 1024,
  async GET(req, ctx, params) {
    if (!(await verifyOrgAccess(TABLES.organizations, params.id, ctx.orgId))) return notFound('Organization not found')
    if (!MANAGERS.includes(ctx.role)) return forbidden('Only owners and admins can view SCIM settings')
    const { data, error } = await supabaseAdmin.from(TABLES.scim_tokens).select('token_prefix, created_at, last_used_at').eq('org_id', ctx.orgId).is('revoked_at', null).maybeSingle()
    if (error) { requestLogger(req, ctx).error({ error }, 'Could not read SCIM settings'); return serverError('Could not read SCIM settings') }
    const base = (process.env.NEXT_PUBLIC_APP_URL || new URL(req.url).origin).replace(/\/+$/, '')
    return ok({ configured: !!data, tokenPrefix: data?.token_prefix ?? null, createdAt: data?.created_at ?? null, lastUsedAt: data?.last_used_at ?? null, baseUrl: `${base}/api/scim/v2` })
  },

  /** Creates a token, replacing any current one (rotation). The old token stops working at once. */
  async POST(req, ctx, params) {
    if (!(await verifyOrgAccess(TABLES.organizations, params.id, ctx.orgId))) return notFound('Organization not found')
    if (!MANAGERS.includes(ctx.role)) return forbidden('Only owners and admins can create a SCIM token')
    const log = requestLogger(req, ctx)
    const { token, hash, prefix } = generateScimToken()
    const { error: revokeError } = await supabaseAdmin.from(TABLES.scim_tokens).update({ revoked_at: new Date().toISOString() }).eq('org_id', ctx.orgId).is('revoked_at', null)
    if (revokeError) { log.error({ error: revokeError }, 'Could not retire the previous SCIM token'); return serverError('Could not create a SCIM token') }
    const { data, error } = await supabaseAdmin.from(TABLES.scim_tokens).insert({ org_id: ctx.orgId, created_by: ctx.userId, token_prefix: prefix, token_hash: hash }).select('id, created_at').single()
    if (error || !data) { log.error({ error }, 'Could not store the SCIM token'); return serverError('Could not create a SCIM token') }
    await writeDomainAuditEvent(req, ctx, 'scim.token_created', AUDIT_RESOURCES.API_TOKEN, data.id as string, { prefix })
    const base = (process.env.NEXT_PUBLIC_APP_URL || new URL(req.url).origin).replace(/\/+$/, '')
    return created({ token, tokenPrefix: prefix, createdAt: data.created_at, baseUrl: `${base}/api/scim/v2`, note: 'Copy this token now. It cannot be shown again.' })
  },

  async DELETE(req, ctx, params) {
    if (!(await verifyOrgAccess(TABLES.organizations, params.id, ctx.orgId))) return notFound('Organization not found')
    if (!MANAGERS.includes(ctx.role)) return forbidden('Only owners and admins can revoke the SCIM token')
    const { error } = await supabaseAdmin.from(TABLES.scim_tokens).update({ revoked_at: new Date().toISOString() }).eq('org_id', ctx.orgId).is('revoked_at', null)
    if (error) { requestLogger(req, ctx).error({ error }, 'Could not revoke the SCIM token'); return serverError('Could not revoke the SCIM token') }
    await writeDomainAuditEvent(req, ctx, 'scim.token_revoked', AUDIT_RESOURCES.API_TOKEN, undefined, {})
    return ok({ configured: false })
  },
})

export const { GET, POST, DELETE } = handlers
