import { createHandlers, serverError, ok, badRequest, notFound, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { credentialCache } from '@/services/credential-cache'

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.credentials, id, ctx.orgId)
    if (!resource) return notFound('Credential not found')
    const { data, error } = await supabaseAdmin
      .from(TABLES.credentials)
      .select('id, project_id, integration_id, name, auth_type, is_valid, last_tested_at, last_error, token_expires_at, expiry_alert_sent_7d, expiry_alert_sent_24h, last_token_refresh_at, token_refresh_error, external_store_id, external_secret_path, external_field_map, created_at, updated_at')
      .eq('id', id)
      // Defense in depth: the gate above already proved org access; scope the
      // read to the gated resource's project so a re-keyed row can never be
      // fetched by id alone.
      .eq('project_id', resource.project_id as string)
      .maybeSingle()
    if (error || !data) return notFound('Credential not found')
    const response = ok(data)
    response.headers.set('Cache-Control', 'no-store, private')
    return response
  },

  async DELETE(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.credentials, id, ctx.orgId)
    if (!resource) return notFound('Credential not found')

    const { count: linkedStripeEndpoints, error: linkedError } = await supabaseAdmin
      .from(TABLES.webhooks)
      .select('id', { count: 'exact', head: true })
      .eq('stripe_credential_id', id)
      .not('stripe_endpoint_id', 'is', null)
    if (linkedError) return serverError('Could not verify whether this credential manages Stripe endpoints')
    if ((linkedStripeEndpoints ?? 0) > 0) {
      return badRequest('This Stripe credential manages active or paused webhook endpoints. Delete those endpoints before removing the credential.')
    }

    const { count: linkedShopifyEndpoints, error: linkedShopifyError } = await supabaseAdmin
      .from(TABLES.webhooks)
      .select('id', { count: 'exact', head: true })
      .eq('shopify_credential_id', id)
      .not('shopify_subscription_ids', 'is', null)
    if (linkedShopifyError) return serverError('Could not verify whether this credential manages Shopify subscriptions')
    if ((linkedShopifyEndpoints ?? 0) > 0) {
      return badRequest('This Shopify credential manages webhook subscriptions. Delete those webhook endpoints before removing the credential.')
    }

    const { count: linkedGitHubHooks, error: linkedGitHubError } = await supabaseAdmin
      .from(TABLES.webhooks)
      .select('id', { count: 'exact', head: true })
      .eq('github_credential_id', id)
      .not('github_hook_id', 'is', null)
    if (linkedGitHubError) return serverError('Could not verify whether this credential manages GitHub hooks')
    if ((linkedGitHubHooks ?? 0) > 0) {
      return badRequest('This GitHub credential manages repository webhook hooks. Delete those webhook endpoints before removing the credential.')
    }

    const { count: linkedTelegramWebhooks, error: linkedTelegramError } = await supabaseAdmin
      .from(TABLES.webhooks)
      .select('id', { count: 'exact', head: true })
      .eq('telegram_credential_id', id)
    if (linkedTelegramError) return serverError('Could not verify whether this credential manages a Telegram webhook')
    if ((linkedTelegramWebhooks ?? 0) > 0) {
      return badRequest('This Telegram bot credential manages a webhook endpoint. Delete that endpoint before removing the credential.')
    }

    const { count: linkedPayPalWebhooks, error: linkedPayPalError } = await supabaseAdmin
      .from(TABLES.webhooks)
      .select('id', { count: 'exact', head: true })
      .eq('paypal_credential_id', id)
    if (linkedPayPalError) return serverError('Could not verify whether this credential manages PayPal webhooks')
    if ((linkedPayPalWebhooks ?? 0) > 0) {
      return badRequest('This PayPal app credential manages webhook endpoints. Delete those endpoints before removing the credential.')
    }

    const { error } = await supabaseAdmin.from(TABLES.credentials).delete()
      .eq('id', id)
      .eq('project_id', resource.project_id as string)
    if (error) return serverError('Failed to delete credential')
    // AUDIT fix (M-5): the TTL credential cache had no invalidation path —
    // a deleted or rotated credential could keep authenticating for up to
    // 5 minutes per instance. Clear on every mutation so the cache can never
    // outlive the database state it reflects.
    credentialCache.clear()
    return ok({ deleted: true })
  },
})

export const { GET, DELETE } = handlers
