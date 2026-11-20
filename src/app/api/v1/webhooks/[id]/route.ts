import { createHandlers, serverError, ok, badRequest, notFound, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { encryptCredential } from '@/services/credential-vault'

const handlers = createHandlers({
  async PATCH(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.webhooks, id, ctx.orgId)
    if (!resource) return notFound('Webhook not found')
    const signatureType = String(resource.signature_type || resource.integration_id || 'hmac_sha256')
    if (!['stripe', 'github', 'shopify'].includes(signatureType)) return badRequest('Only provider-managed webhook endpoints accept provider secret updates')
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Invalid JSON body')
    const signingSecret = (body as Record<string, unknown>).signingSecret
    if (typeof signingSecret !== 'string' || !signingSecret.trim() || signingSecret.length > 500) return badRequest('signingSecret must be a non-empty string of at most 500 characters')
    const { error } = await supabaseAdmin.from(TABLES.webhooks).update({ secret: null, secret_encrypted: encryptCredential({ value: signingSecret }) })
      .eq('id', id)
      .eq('project_id', resource.project_id as string)
    if (error) return serverError('Failed to update provider webhook secret')
    return ok({ updated: true })
  },
  async DELETE(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const id = params.id
    // webhook → workflow → project → org
    const resource = await verifyOrgAccess(TABLES.webhooks, id, ctx.orgId)
    if (!resource) return notFound('Webhook not found')

    const { error } = await supabaseAdmin.from(TABLES.webhooks).delete()
      .eq('id', id)
      .eq('project_id', resource.project_id as string)
    if (error) return serverError('Failed to delete webhook')
    return ok({ deleted: true })
  },
})

export const { PATCH, DELETE } = handlers
