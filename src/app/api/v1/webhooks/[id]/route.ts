import { createHandlers, serverError, ok, badRequest, notFound, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { encryptCredential, decryptCredentialAsync } from '@/services/credential-vault'
import { deleteStripeWebhookEndpoint, updateStripeWebhookEndpoint } from '@/services/stripe-webhook-endpoints'
import { deleteShopifyWebhookSubscription } from '@/services/shopify-webhook-subscriptions'
import { deleteGitHubWebhookSubscription, updateGitHubWebhookSubscription } from '@/services/github-webhook-subscriptions'
import { createTelegramWebhookSubscription, getTelegramWebhookSubscription, deleteTelegramWebhookSubscription } from '@/services/telegram-webhook-subscriptions'
import { safeSingle } from '@/lib/safe-single'
import logger from '@/lib/logger'
import { deletePayPalWebhook } from '@/services/webhook-registration'

const handlers = createHandlers({
  async PATCH(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.webhooks, id, ctx.orgId)
    if (!resource) return notFound('Webhook not found')
    const signatureType = String(resource.signature_type || resource.integration_id || 'hmac_sha256')
    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Invalid JSON body')
    const input = body as Record<string, unknown>

    if (!['stripe', 'github', 'shopify', 'telegram'].includes(signatureType)) {
      // Endpoints without a provider-side registration (payment, generic signed) only support the local on/off switch.
      const keys = Object.keys(input)
      if (keys.length !== 1 || keys[0] !== 'isActive' || typeof input.isActive !== 'boolean') {
        return badRequest('Only provider-managed webhook endpoints can be updated here')
      }
      const { data: persisted, error } = await supabaseAdmin.from(TABLES.webhooks)
        .update({ is_active: input.isActive })
        .eq('id', id).eq('project_id', String(resource.project_id))
        .select('id').maybeSingle()
      if (error || !persisted) return serverError('LaylaFlow could not update this endpoint')
      return ok({ updated: true })
    }

    if (signatureType === 'stripe' && (input.eventTypes !== undefined || input.isActive !== undefined)) {
      if (!resource.stripe_endpoint_id || !resource.stripe_credential_id) return serverError('Stripe endpoint management metadata is missing')
      const eventTypes = input.eventTypes
      const isActive = input.isActive
      if (eventTypes !== undefined && (!Array.isArray(eventTypes) || eventTypes.length > 100 || eventTypes.some((value) => typeof value !== 'string' || !value.trim() || value.length > 200))) {
        return badRequest('eventTypes must be an array of at most 100 non-empty event names')
      }
      const normalizedEventTypes = Array.isArray(eventTypes)
        ? [...new Set(eventTypes.map((value) => (value as string).trim()))]
        : undefined
      if (normalizedEventTypes?.includes('*') && normalizedEventTypes.length > 1) {
        return badRequest('The wildcard event subscription cannot be combined with specific event names')
      }
      if (isActive !== undefined && typeof isActive !== 'boolean') return badRequest('isActive must be a boolean')
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials).select('encrypted_data')
          .eq('id', String(resource.stripe_credential_id)).eq('project_id', String(resource.project_id)),
      )
      if (credentialError || typeof credential?.encrypted_data !== 'string') return serverError('Stripe API credential is unavailable; reconnect it before updating this endpoint')
      let stripeApiKey = ''
      try {
        const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
        stripeApiKey = typeof credentialData.apiKey === 'string' ? credentialData.apiKey : typeof credentialData.api_key === 'string' ? credentialData.api_key : ''
        if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(stripeApiKey)) return serverError('Stored Stripe API credential is invalid')
        await updateStripeWebhookEndpoint(stripeApiKey, String(resource.stripe_endpoint_id), {
          ...(normalizedEventTypes ? { eventTypes: normalizedEventTypes } : {}),
          ...(typeof isActive === 'boolean' ? { isActive } : {}),
        })
      } catch (error) {
        logger.error({ error, webhookId: id }, 'Failed to update remote Stripe webhook endpoint')
        return serverError('Stripe could not update the remote endpoint; LaylaFlow settings were not changed')
      }
      const updates: Record<string, unknown> = {}
      if (normalizedEventTypes) updates.event_types = normalizedEventTypes
      if (typeof isActive === 'boolean') updates.is_active = isActive
      const { data: persisted, error } = await supabaseAdmin.from(TABLES.webhooks).update(updates)
        .eq('id', id).eq('project_id', String(resource.project_id)).select('id').maybeSingle()
      if (error || !persisted) {
        // Stripe is the source of truth for delivery. If our local write fails,
        // compensate remotely so the provider and LaylaFlow do not silently diverge.
        try {
          await updateStripeWebhookEndpoint(stripeApiKey, String(resource.stripe_endpoint_id), {
            eventTypes: Array.isArray(resource.event_types)
              ? resource.event_types.filter((value): value is string => typeof value === 'string')
              : [],
            isActive: resource.is_active === true,
          })
        } catch (rollbackError) {
          logger.error({ rollbackError, webhookId: id }, 'Failed to roll back Stripe endpoint after local persistence failure')
          return serverError('Stripe was updated, but LaylaFlow could not save the change and automatic rollback failed. Reconcile this endpoint in Stripe.')
        }
        logger.error({ error, webhookId: id }, 'Stripe endpoint update was rolled back after local persistence failed')
        return serverError('LaylaFlow could not save the endpoint settings; Stripe was rolled back to the previous configuration')
      }
      return ok({ updated: true })
    }

    if (signatureType === 'telegram' && input.signingSecret !== undefined) {
      const signingSecret = input.signingSecret
      if (typeof signingSecret !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(signingSecret)) {
        return badRequest('Telegram secret token must contain 1–256 letters, numbers, underscores, or hyphens')
      }
      if (!resource.telegram_credential_id) return serverError('Telegram bot credential metadata is missing')
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials).select('encrypted_data')
          .eq('id', String(resource.telegram_credential_id)).eq('project_id', String(resource.project_id)),
      )
      if (credentialError || typeof credential?.encrypted_data !== 'string') return serverError('Telegram bot credential is unavailable; reconnect it before rotating the secret token')
      const { data: currentWebhook, error: webhookError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.webhooks).select('secret_encrypted')
          .eq('id', id).eq('project_id', String(resource.project_id)),
      )
      if (webhookError || typeof currentWebhook?.secret_encrypted !== 'string') return serverError('Current Telegram secret token is unavailable for safe rotation')
      const appUrl = process.env.NEXT_PUBLIC_APP_URL
      if (!appUrl) return serverError('NEXT_PUBLIC_APP_URL is not configured')
      let expectedUrl: string
      try {
        const baseUrl = new URL(appUrl)
        if (baseUrl.protocol !== 'https:') return serverError('Telegram webhook rotation requires an HTTPS NEXT_PUBLIC_APP_URL')
        expectedUrl = new URL(`/api/webhooks/${encodeURIComponent(String(resource.path))}`, baseUrl).toString()
      } catch {
        return serverError('NEXT_PUBLIC_APP_URL is not a valid absolute URL')
      }
      let token = ''
      let previousSecret = ''
      const eventTypes = Array.isArray(resource.event_types)
        ? resource.event_types.filter((value): value is string => typeof value === 'string')
        : []
      try {
        const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
        token = typeof credentialData.botToken === 'string' ? credentialData.botToken : typeof credentialData.apiKey === 'string' ? credentialData.apiKey : ''
        const secretData = await decryptCredentialAsync(String(currentWebhook.secret_encrypted))
        previousSecret = typeof secretData.value === 'string' ? secretData.value : ''
        if (!token || !previousSecret || !eventTypes.length) return serverError('Stored Telegram bot credential, secret token, or update types are invalid')
        await createTelegramWebhookSubscription(token, expectedUrl, signingSecret, eventTypes)
      } catch (error) {
        logger.error({ error, webhookId: id }, 'Failed to rotate remote Telegram webhook secret token')
        return serverError('Telegram could not update the bot webhook secret token; LaylaFlow settings were not changed')
      }
      const { data: persisted, error } = await supabaseAdmin.from(TABLES.webhooks).update({
        secret: null,
        secret_encrypted: encryptCredential({ value: signingSecret }),
      }).eq('id', id).eq('project_id', String(resource.project_id)).select('id').maybeSingle()
      if (error || !persisted) {
        try {
          await createTelegramWebhookSubscription(token, expectedUrl, previousSecret, eventTypes)
        } catch (rollbackError) {
          logger.error({ rollbackError, webhookId: id }, 'Failed to restore Telegram secret token after local persistence failure')
          return serverError('Telegram accepted the new secret token, but LaylaFlow could not save it and rollback failed. Reconcile the bot webhook manually.')
        }
        return serverError('LaylaFlow could not save the new Telegram secret token; the bot webhook was rolled back')
      }
      return ok({ updated: true })
    }

    if (signatureType === 'github' && input.signingSecret !== undefined) {
      const signingSecret = input.signingSecret
      if (typeof signingSecret !== 'string' || !signingSecret.trim() || signingSecret.length > 500) return badRequest('signingSecret must be a non-empty string of at most 500 characters')
      if (!resource.github_hook_id || !resource.github_credential_id || !resource.github_owner || !resource.github_repo) {
        return serverError('GitHub repository hook management metadata is missing')
      }
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials).select('encrypted_data')
          .eq('id', String(resource.github_credential_id)).eq('project_id', String(resource.project_id)),
      )
      if (credentialError || typeof credential?.encrypted_data !== 'string') return serverError('GitHub API credential is unavailable; reconnect it before rotating the hook secret')
      const { data: currentWebhook, error: webhookError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.webhooks).select('secret_encrypted')
          .eq('id', id).eq('project_id', String(resource.project_id)),
      )
      if (webhookError || typeof currentWebhook?.secret_encrypted !== 'string') return serverError('Current GitHub webhook secret is unavailable for safe rotation')
      const appUrl = process.env.NEXT_PUBLIC_APP_URL
      if (!appUrl) return serverError('NEXT_PUBLIC_APP_URL is not configured')
      let expectedUrl: string
      try {
        const baseUrl = new URL(appUrl)
        if (baseUrl.protocol !== 'https:') return serverError('GitHub webhook rotation requires an HTTPS NEXT_PUBLIC_APP_URL')
        expectedUrl = new URL(`/api/webhooks/${encodeURIComponent(String(resource.path))}`, baseUrl).toString()
      } catch {
        return serverError('NEXT_PUBLIC_APP_URL is not a valid absolute URL')
      }
      let token = ''
      let previousSecret = ''
      try {
        const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
        token = typeof credentialData.token === 'string'
          ? credentialData.token
          : typeof credentialData.access_token === 'string'
            ? credentialData.access_token
            : typeof credentialData.accessToken === 'string' ? credentialData.accessToken : typeof credentialData.botToken === 'string' ? credentialData.botToken : ''
        const secretData = await decryptCredentialAsync(String(currentWebhook.secret_encrypted))
        previousSecret = typeof secretData.value === 'string' ? secretData.value : ''
        if (!token || !previousSecret) return serverError('Stored GitHub credential or webhook secret is invalid')
        await updateGitHubWebhookSubscription(token, String(resource.github_owner), String(resource.github_repo), Number(resource.github_hook_id), { secret: signingSecret, url: expectedUrl })
      } catch (error) {
        logger.error({ error, webhookId: id }, 'Failed to rotate remote GitHub webhook secret')
        return serverError('GitHub could not update the repository hook secret; LaylaFlow settings were not changed')
      }
      const { data: persisted, error } = await supabaseAdmin.from(TABLES.webhooks).update({
        secret: null,
        secret_encrypted: encryptCredential({ value: signingSecret }),
      }).eq('id', id).eq('project_id', String(resource.project_id)).select('id').maybeSingle()
      if (error || !persisted) {
        try {
          await updateGitHubWebhookSubscription(token, String(resource.github_owner), String(resource.github_repo), Number(resource.github_hook_id), { secret: previousSecret, url: expectedUrl })
        } catch (rollbackError) {
          logger.error({ rollbackError, webhookId: id }, 'Failed to restore GitHub webhook secret after local persistence failure')
          return serverError('GitHub accepted the new secret, but LaylaFlow could not save it and rollback failed. Reconcile the hook secret manually.')
        }
        return serverError('LaylaFlow could not save the new secret; GitHub was rolled back to the previous secret')
      }
      return ok({ updated: true })
    }

    if (signatureType === 'stripe') return badRequest('Stripe signing secrets are generated and rotated by Stripe; use event subscription controls instead')
    const signingSecret = input.signingSecret
    if (typeof signingSecret !== 'string' || !signingSecret.trim() || signingSecret.length > 500) return badRequest('signingSecret must be a non-empty string of at most 500 characters')
    const { error } = await supabaseAdmin.from(TABLES.webhooks).update({ secret: null, secret_encrypted: encryptCredential({ value: signingSecret }) })
      .eq('id', id).eq('project_id', resource.project_id as string)
    if (error) return serverError('Failed to update provider webhook secret')
    return ok({ updated: true })
  },
  async DELETE(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const id = params.id
    // webhook → workflow → project → org
    const resource = await verifyOrgAccess(TABLES.webhooks, id, ctx.orgId)
    if (!resource) return notFound('Webhook not found')

    if (resource.paypal_webhook_id || resource.paypal_credential_id) {
      if (!resource.paypal_webhook_id || !resource.paypal_credential_id) return serverError('PayPal webhook management metadata is incomplete; the remote endpoint was preserved')
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials).select('encrypted_data')
          .eq('id', String(resource.paypal_credential_id)).eq('project_id', String(resource.project_id)),
      )
      if (credentialError || typeof credential?.encrypted_data !== 'string') {
        return serverError('PayPal app credential is unavailable; reconnect it before deleting this managed endpoint')
      }
      try {
        const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
        await deletePayPalWebhook(String(resource.paypal_webhook_id), { ...credentialData, sandbox: resource.paypal_sandbox === true })
      } catch (error) {
        logger.error({ error, webhookId: id }, 'Failed to remove remote PayPal webhook endpoint')
        return serverError('PayPal could not remove the remote endpoint; the LaylaFlow record was preserved')
      }
    }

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
        return serverError('Stripe could not remove the remote endpoint; the LaylaFlow record was preserved')
      }
    }

    if (resource.telegram_credential_id) {
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials).select('encrypted_data')
          .eq('id', String(resource.telegram_credential_id)).eq('project_id', String(resource.project_id)),
      )
      if (credentialError || typeof credential?.encrypted_data !== 'string') {
        return serverError('Telegram bot credential is unavailable; reconnect it before deleting this webhook')
      }
      try {
        const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
        const token = typeof credentialData.botToken === 'string' ? credentialData.botToken : typeof credentialData.apiKey === 'string' ? credentialData.apiKey : ''
        if (!token) return serverError('Stored Telegram bot credential is invalid')
        const appUrl = process.env.NEXT_PUBLIC_APP_URL
        if (!appUrl) return serverError('NEXT_PUBLIC_APP_URL is not configured')
        const expectedUrl = new URL(`/api/webhooks/${encodeURIComponent(String(resource.path))}`, appUrl).toString()
        const remote = await getTelegramWebhookSubscription(token)
        if (remote.url && remote.url !== expectedUrl) {
          return serverError('Telegram webhook URL was changed outside LaylaFlow. Check or restore the bot webhook before deleting this endpoint.')
        }
        if (remote.url === expectedUrl) await deleteTelegramWebhookSubscription(token)
      } catch (error) {
        logger.error({ error, webhookId: id }, 'Failed to remove Telegram bot webhook')
        return serverError('Telegram could not remove the remote webhook; the LaylaFlow record was preserved')
      }
    }

    if (resource.github_hook_id && resource.github_credential_id && resource.github_owner && resource.github_repo) {
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials)
          .select('encrypted_data')
          .eq('id', String(resource.github_credential_id))
          .eq('project_id', String(resource.project_id)),
      )
      if (credentialError || typeof credential?.encrypted_data !== 'string') {
        return serverError('GitHub API credential is unavailable; reconnect it before deleting this managed hook')
      }
      try {
        const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
        const token = typeof credentialData.token === 'string'
          ? credentialData.token
          : typeof credentialData.access_token === 'string'
            ? credentialData.access_token
            : typeof credentialData.accessToken === 'string'
              ? credentialData.accessToken
              : typeof credentialData.botToken === 'string' ? credentialData.botToken : ''
        if (!token) return serverError('Stored GitHub API credential is invalid')
        await deleteGitHubWebhookSubscription(token, String(resource.github_owner), String(resource.github_repo), Number(resource.github_hook_id))
      } catch (error) {
        logger.error({ error, webhookId: id }, 'Failed to remove GitHub repository hook')
        return serverError('GitHub could not remove the remote hook; the LaylaFlow record was preserved')
      }
    }

    if (resource.shopify_subscription_ids && resource.shopify_credential_id) {
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials)
          .select('encrypted_data')
          .eq('id', String(resource.shopify_credential_id))
          .eq('project_id', String(resource.project_id)),
      )
      if (credentialError || typeof credential?.encrypted_data !== 'string') {
        return serverError('Shopify API credential is unavailable; reconnect it before deleting these managed subscriptions')
      }
      try {
        const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
        const apiToken = typeof credentialData.apiKey === 'string' ? credentialData.apiKey : ''
        const shopDomain = typeof credentialData.shop === 'string' ? credentialData.shop : ''
        if (!apiToken || !shopDomain) return serverError('Stored Shopify API credential is invalid')
        await deleteShopifyWebhookSubscription(apiToken, shopDomain, String(resource.shopify_subscription_ids))
      } catch (error) {
        logger.error({ error, webhookId: id }, 'Failed to remove Shopify webhook subscriptions')
        return serverError('Shopify could not remove the remote subscriptions; the LaylaFlow record was preserved')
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
