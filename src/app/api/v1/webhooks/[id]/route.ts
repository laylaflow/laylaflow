import { createHandlers, serverError, ok, badRequest, notFound, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { encryptCredential, decryptCredentialAsync } from '@/services/credential-vault'
import { deleteStripeWebhookEndpoint } from '@/services/stripe-webhook-endpoints'
import { safeSingle } from '@/lib/safe-single'
import logger from '@/lib/logger'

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

    if (resource.stripe_endpoint_id && resource.stripe_credential_id) {
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials)
          .select('encrypted_data')
          .eq('id', String(resource.stripe_credential_id))
          .eq('project_id', String(resource.project_id)),
      )
      if (credentialError || typeof credential?.encrypted_data !== 'string') {
        return serverError('Stripe API credential is unavailable; reconnect it before deleting this managed endpoint')
      }
      try {
        const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
        const apiKey = typeof credentialData.apiKey === 'string'
          ? credentialData.apiKey
          : typeof credentialData.api_key === 'string' ? credentialData.api_key : ''
        if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(apiKey)) {
          return serverError('Stored Stripe API credential is invalid')
        }
        await deleteStripeWebhookEndpoint(apiKey, String(resource.stripe_endpoint_id))
      } catch (error) {
        logger.error({ error, webhookId: id }, 'Failed to remove remote Stripe webhook endpoint')
        return serverError('Stripe could not remove the remote endpoint; the FlowPilot record was preserved')
      }
    }

    const { error } = await supabaseAdmin.from(TABLES.webhooks).delete()
      .eq('id', id)
      .eq('project_id', resource.project_id as string)
    if (error) return serverError('Failed to delete webhook')
    return ok({ deleted: true })
  },
})

export const { PATCH, DELETE } = handlers
