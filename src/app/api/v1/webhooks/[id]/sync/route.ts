import { createHandlers, ok, badRequest, notFound, serverError, verifyOrgAccess, requireOrgRole } from '@/lib/api-handler'
import { safeSingle } from '@/lib/safe-single'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { decryptCredentialAsync } from '@/services/credential-vault'
import { getStripeWebhookEndpoint, updateStripeWebhookEndpoint } from '@/services/stripe-webhook-endpoints'
import { createShopifyWebhookSubscription, deleteShopifyWebhookSubscription, getShopifyWebhookSubscription, normalizeShopifyWebhookTopic } from '@/services/shopify-webhook-subscriptions'
import { createGitHubWebhookSubscription, deleteGitHubWebhookSubscription, getGitHubWebhookSubscription, updateGitHubWebhookSubscription } from '@/services/github-webhook-subscriptions'
import { createTelegramWebhookSubscription, getTelegramWebhookSubscription } from '@/services/telegram-webhook-subscriptions'
import logger from '@/lib/logger'
import { AUDIT_ACTIONS, writeDomainAuditEvent } from '@/services/audit-domain-events'

type ReconcileAction = 'check' | 'import' | 'restore'

function sameEvents(local: unknown, remote: string[]): boolean {
  const normalize = (values: string[]) => [...new Set(values)].sort()
  const localEvents = Array.isArray(local) ? local.filter((value): value is string => typeof value === 'string') : []
  const remoteEvents = remote.includes('*') ? [] : remote
  return JSON.stringify(normalize(localEvents)) === JSON.stringify(normalize(remoteEvents))
}

const handlers = createHandlers({
  async POST(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin'])
    if (denial) return denial
    const webhook = await verifyOrgAccess(TABLES.webhooks, params.id, ctx.orgId)
    if (!webhook) return notFound('Webhook not found')
    const provider = String(webhook.signature_type || webhook.integration_id || '')
    if (!['stripe', 'shopify', 'github', 'telegram'].includes(provider)) return badRequest('Only Stripe-, Shopify-, GitHub-, or Telegram-managed webhook endpoints can be synchronized')

    let body: unknown
    try { body = await req.json() } catch { return badRequest('Invalid JSON body') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest('Invalid JSON body')
    const action = ((body as Record<string, unknown>).action ?? 'check') as ReconcileAction
    if (!['check', 'import', 'restore'].includes(action)) return badRequest('action must be check, import, or restore')

    if (provider === 'telegram') {
      if (action === 'import') return badRequest('Telegram webhook settings cannot be imported; the FlowPilot endpoint is canonical')
      const credentialId = String(webhook.telegram_credential_id || '')
      if (!credentialId) return serverError('Telegram bot credential metadata is missing')
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials).select('encrypted_data')
          .eq('id', credentialId).eq('project_id', String(webhook.project_id)),
      )
      if (credentialError || typeof credential?.encrypted_data !== 'string') {
        return serverError('Telegram bot credential is unavailable; reconnect it before checking webhook state')
      }
      const { data: secretRecord, error: secretError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.webhooks).select('secret_encrypted')
          .eq('id', params.id).eq('project_id', String(webhook.project_id)),
      )
      if (secretError || typeof secretRecord?.secret_encrypted !== 'string') return serverError('Telegram webhook secret token is unavailable')
      try {
        const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
        const token = typeof credentialData.botToken === 'string' ? credentialData.botToken : typeof credentialData.apiKey === 'string' ? credentialData.apiKey : ''
        const secretData = await decryptCredentialAsync(String(secretRecord.secret_encrypted))
        const secretToken = typeof secretData.value === 'string' ? secretData.value : ''
        if (!token || !secretToken) return serverError('Stored Telegram bot token or webhook secret token is invalid')
        const appUrl = process.env.NEXT_PUBLIC_APP_URL
        if (!appUrl) return serverError('NEXT_PUBLIC_APP_URL is not configured')
        const baseUrl = new URL(appUrl)
        if (baseUrl.protocol !== 'https:') return serverError('Telegram webhook reconciliation requires an HTTPS NEXT_PUBLIC_APP_URL')
        const expectedUrl = new URL(`/api/webhooks/${encodeURIComponent(String(webhook.path))}`, baseUrl).toString()
        const eventTypes = Array.isArray(webhook.event_types)
          ? webhook.event_types.filter((value): value is string => typeof value === 'string')
          : []
        if (!eventTypes.length || eventTypes.length > 20) return serverError('FlowPilot Telegram update metadata is invalid')
        let remote = await getTelegramWebhookSubscription(token)
        let restored = false
        const differences: string[] = []
        if (!remote.url) differences.push('webhook_not_set')
        else if (remote.url !== expectedUrl) differences.push('destination_url')
        if (JSON.stringify([...(remote.allowed_updates || [])].sort()) !== JSON.stringify([...eventTypes].sort())) differences.push('allowed_updates')
        if (action === 'restore' && differences.length) {
          await createTelegramWebhookSubscription(token, expectedUrl, secretToken, eventTypes)
          restored = true
          remote = await getTelegramWebhookSubscription(token)
        }
        const remoteMissing = !remote.url
        const finalDifferences: string[] = []
        if (remoteMissing) finalDifferences.push('webhook_not_set')
        else if (remote.url !== expectedUrl) finalDifferences.push('destination_url')
        if (JSON.stringify([...(remote.allowed_updates || [])].sort()) !== JSON.stringify([...eventTypes].sort())) finalDifferences.push('allowed_updates')
        await writeDomainAuditEvent(req, ctx, remoteMissing
          ? AUDIT_ACTIONS.TELEGRAM_WEBHOOK_RECONCILIATION_MISSING
          : restored
            ? AUDIT_ACTIONS.TELEGRAM_WEBHOOK_RECONCILIATION_RESTORED
            : AUDIT_ACTIONS.TELEGRAM_WEBHOOK_RECONCILIATION_CHECKED,
          'webhook', params.id, {
            provider: 'telegram',
            action,
            remoteMissing,
            drift: finalDifferences.length > 0,
            differences: finalDifferences,
            pendingUpdateCount: remote.pending_update_count,
          })
        return ok({
          action,
          remoteMissing,
          drift: finalDifferences.length > 0,
          local: { eventTypes, destinationUrl: expectedUrl },
          remote: { destinationUrl: remote.url, allowedUpdates: remote.allowed_updates || [], pendingUpdateCount: remote.pending_update_count, lastErrorDate: remote.last_error_date ?? null },
          differences: finalDifferences,
          checkedAt: new Date().toISOString(),
          message: remoteMissing
            ? 'The Telegram bot has no active webhook URL. Restore the webhook after confirming the bot token.'
            : finalDifferences.length
              ? 'Telegram webhook settings differ from FlowPilot.'
              : restored
                ? 'Telegram webhook settings were restored and verified.'
                : 'Telegram webhook settings match FlowPilot.',
        })
      } catch (error) {
        logger.error({ error, webhookId: params.id, action }, 'Telegram webhook reconciliation failed')
        return serverError(action === 'restore'
          ? 'Unable to restore the Telegram bot webhook. Check the live state before retrying.'
          : 'Unable to check the live Telegram webhook. No provider settings were changed.')
      }
    }

    if (provider === 'github') {
      if (action === 'import') return badRequest('GitHub hook settings cannot be imported; the FlowPilot configuration is canonical')
      const credentialId = String(webhook.github_credential_id || '')
      const owner = String(webhook.github_owner || '')
      const repo = String(webhook.github_repo || '')
      const hookId = Number(webhook.github_hook_id || 0)
      if (!credentialId || !owner || !repo) return serverError('GitHub repository hook management metadata is missing')
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials).select('encrypted_data')
          .eq('id', credentialId).eq('project_id', String(webhook.project_id)),
      )
      if (credentialError || typeof credential?.encrypted_data !== 'string') {
        return serverError('GitHub API credential is unavailable; reconnect it before checking hook state')
      }
      const { data: secretRecord, error: secretError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.webhooks).select('secret_encrypted')
          .eq('id', params.id).eq('project_id', String(webhook.project_id)),
      )
      if (secretError || typeof secretRecord?.secret_encrypted !== 'string') return serverError('GitHub webhook secret is unavailable')
      try {
        const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
        const token = typeof credentialData.token === 'string'
          ? credentialData.token
          : typeof credentialData.access_token === 'string'
            ? credentialData.access_token
            : typeof credentialData.accessToken === 'string'
              ? credentialData.accessToken
              : typeof credentialData.botToken === 'string' ? credentialData.botToken : ''
        const secretData = await decryptCredentialAsync(String(secretRecord.secret_encrypted))
        const secret = typeof secretData.value === 'string' ? secretData.value : ''
        if (!token || !secret) return serverError('Stored GitHub token or webhook secret is invalid')
        const appUrl = process.env.NEXT_PUBLIC_APP_URL
        if (!appUrl) return serverError('NEXT_PUBLIC_APP_URL is not configured')
        const baseUrl = new URL(appUrl)
        if (baseUrl.protocol !== 'https:') return serverError('GitHub webhook reconciliation requires an HTTPS NEXT_PUBLIC_APP_URL')
        const expectedUrl = new URL(`/api/webhooks/${encodeURIComponent(String(webhook.path))}`, baseUrl).toString()
        const eventTypes = Array.isArray(webhook.event_types)
          ? webhook.event_types.filter((value): value is string => typeof value === 'string')
          : []
        if (!eventTypes.length || eventTypes.length > 20) return serverError('FlowPilot GitHub event metadata is invalid')
        const localActive = webhook.is_active === true
        let remote = hookId > 0 ? await getGitHubWebhookSubscription(token, owner, repo, hookId) : null
        let restored = false
        if (action === 'restore') {
          if (!remote) {
            const created = await createGitHubWebhookSubscription(token, owner, repo, expectedUrl, secret, eventTypes)
            const { data: persisted, error: persistError } = await supabaseAdmin.from(TABLES.webhooks)
              .update({ github_hook_id: created.id })
              .eq('id', params.id).eq('project_id', String(webhook.project_id))
              .select('id').maybeSingle()
            if (persistError || !persisted) {
              try { await deleteGitHubWebhookSubscription(token, owner, repo, created.id) } catch (rollbackError) {
                logger.error({ rollbackError, webhookId: params.id, hookId: created.id }, 'Failed to roll back recreated GitHub hook after persistence failure')
              }
              return serverError('GitHub recreated the hook, but FlowPilot could not save its ID. Retry reconciliation after reviewing GitHub.')
            }
            restored = true
            remote = await getGitHubWebhookSubscription(token, owner, repo, created.id)
          } else {
            await updateGitHubWebhookSubscription(token, owner, repo, hookId, {
              events: eventTypes,
              active: localActive,
              secret,
              url: expectedUrl,
            })
            restored = true
            remote = await getGitHubWebhookSubscription(token, owner, repo, hookId)
          }
        }
        const differences: string[] = []
        if (!remote) differences.push('hook_missing_in_github')
        else {
          if (remote.active !== localActive) differences.push('active')
          if (JSON.stringify([...remote.events].sort()) !== JSON.stringify([...eventTypes].sort())) differences.push('events')
          if (remote.url !== expectedUrl) differences.push('destination_url')
        }
        const remoteMissing = !remote
        await writeDomainAuditEvent(req, ctx, remoteMissing
          ? AUDIT_ACTIONS.GITHUB_WEBHOOK_RECONCILIATION_MISSING
          : restored
            ? AUDIT_ACTIONS.GITHUB_WEBHOOK_RECONCILIATION_RESTORED
            : AUDIT_ACTIONS.GITHUB_WEBHOOK_RECONCILIATION_CHECKED,
          'webhook', params.id, {
            provider: 'github',
            action,
            remoteMissing,
            drift: differences.length > 0,
            differences,
            remoteHookId: remote?.id ?? hookId,
            remoteEventCount: remote?.events.length ?? 0,
          })
        return ok({
          action,
          remoteMissing,
          drift: differences.length > 0,
          local: { isActive: localActive, eventTypes, destinationUrl: expectedUrl },
          remote: remote ? { id: remote.id, isActive: remote.active, eventTypes: remote.events, destinationUrl: remote.url } : null,
          differences,
          checkedAt: new Date().toISOString(),
          message: remoteMissing
            ? 'The GitHub repository hook is missing. Restore it after confirming the repository and token permissions.'
            : differences.length
              ? 'GitHub hook settings differ from FlowPilot.'
              : restored
                ? 'GitHub hook settings were restored and verified.'
                : 'GitHub hook settings match FlowPilot.',
        })
      } catch (error) {
        logger.error({ error, webhookId: params.id, action }, 'GitHub webhook reconciliation failed')
        return serverError(action === 'restore'
          ? 'Unable to restore the GitHub repository hook. Check its live state before retrying.'
          : 'Unable to check the live GitHub hook. No provider settings were changed.')
      }
    }

    if (provider === 'shopify') {
      if (action === 'import') return badRequest('Shopify subscription state cannot be imported; the FlowPilot topic list is canonical')
      const credentialId = String(webhook.shopify_credential_id || '')
      if (!credentialId) return serverError('Shopify subscription credential metadata is missing')
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials).select('encrypted_data')
          .eq('id', credentialId).eq('project_id', String(webhook.project_id)),
      )
      if (credentialError || typeof credential?.encrypted_data !== 'string') {
        return serverError('Shopify API credential is unavailable; reconnect it before checking subscription state')
      }
      try {
        const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
        const accessToken = typeof credentialData.apiKey === 'string' ? credentialData.apiKey : ''
        const shopDomain = typeof credentialData.shop === 'string' ? credentialData.shop : ''
        if (!accessToken || !shopDomain) return serverError('Stored Shopify API credential is invalid')
        const appUrl = process.env.NEXT_PUBLIC_APP_URL
        if (!appUrl) return serverError('NEXT_PUBLIC_APP_URL is not configured')
        const expectedUrl = new URL(`/api/webhooks/${encodeURIComponent(String(webhook.path))}`, appUrl).toString()
        const eventTypes = Array.isArray(webhook.event_types)
          ? webhook.event_types.filter((value): value is string => typeof value === 'string')
          : []
        if (!eventTypes.length || eventTypes.length > 20) return serverError('FlowPilot Shopify topic metadata is invalid')
        const subscriptionIds = String(webhook.shopify_subscription_ids || '').split(',').map((value) => value.trim()).filter(Boolean)
        if (subscriptionIds.length > eventTypes.length) return serverError('Shopify subscription metadata contains more IDs than configured topics; reconcile manually before restoring')
        let metadataCountMismatch = subscriptionIds.length !== eventTypes.length
        while (subscriptionIds.length < eventTypes.length) subscriptionIds.push('')

        const readRemote = async () => {
          const states: Array<{ id: string; topic: string; uri: string } | null> = []
          for (const subscriptionId of subscriptionIds) {
            states.push(subscriptionId
              ? await getShopifyWebhookSubscription(accessToken, shopDomain, subscriptionId)
              : null)
          }
          return states
        }
        let remote = await readRemote()
        let restoredCount = 0
        const missingIndexes = remote.map((item, index) => item ? -1 : index).filter((index) => index >= 0)
        if (action === 'restore' && missingIndexes.length) {
          const missingTopics = missingIndexes.map((index) => eventTypes[index])
          const created = await createShopifyWebhookSubscription(accessToken, shopDomain, expectedUrl, missingTopics)
          const createdIds = created.id.split(',').filter(Boolean)
          if (createdIds.length !== missingIndexes.length) {
            try { await deleteShopifyWebhookSubscription(accessToken, shopDomain, created.id) } catch (rollbackError) {
              logger.error({ rollbackError, webhookId: params.id }, 'Failed to roll back incomplete Shopify subscription restoration')
            }
            return serverError('Shopify did not create every missing topic subscription')
          }
          for (let index = 0; index < missingIndexes.length; index += 1) {
            subscriptionIds[missingIndexes[index]] = createdIds[index]
          }
          restoredCount = createdIds.length
          metadataCountMismatch = false
          const { data: persisted, error: persistError } = await supabaseAdmin.from(TABLES.webhooks)
            .update({ shopify_subscription_ids: subscriptionIds.join(',') })
            .eq('id', params.id).eq('project_id', String(webhook.project_id))
            .select('id').maybeSingle()
          if (persistError || !persisted) {
            try { await deleteShopifyWebhookSubscription(accessToken, shopDomain, created.id) } catch (rollbackError) {
              logger.error({ rollbackError, webhookId: params.id }, 'Failed to roll back Shopify subscriptions after local persistence failure')
            }
            return serverError('Shopify recreated the missing subscriptions, but FlowPilot could not save their IDs. Retry reconciliation after reviewing Shopify.')
          }
          remote = await readRemote()
        }

        const differences: string[] = []
        if (metadataCountMismatch) differences.push('subscription_metadata_count')
        for (let index = 0; index < remote.length; index += 1) {
          const subscription = remote[index]
          if (!subscription) {
            differences.push(`subscription_missing:${index + 1}`)
            continue
          }
          const expectedTopic = normalizeShopifyWebhookTopic(eventTypes[index]).topic
          if (subscription.topic !== expectedTopic) differences.push(`topic_mismatch:${index + 1}`)
          if (subscription.uri !== expectedUrl) differences.push(`destination_mismatch:${index + 1}`)
        }
        const remoteMissing = remote.some((subscription) => !subscription)
        await writeDomainAuditEvent(req, ctx, remoteMissing
          ? AUDIT_ACTIONS.SHOPIFY_WEBHOOK_RECONCILIATION_MISSING
          : restoredCount > 0
            ? AUDIT_ACTIONS.SHOPIFY_WEBHOOK_RECONCILIATION_RESTORED
            : AUDIT_ACTIONS.SHOPIFY_WEBHOOK_RECONCILIATION_CHECKED,
          'webhook', params.id, {
            provider: 'shopify',
            action,
            remoteMissing,
            drift: differences.length > 0,
            differences,
            remoteSubscriptionCount: remote.filter(Boolean).length,
          })
        return ok({
          action,
          remoteMissing,
          drift: differences.length > 0,
          local: { eventTypes, destinationUrl: expectedUrl, subscriptionIds },
          remote,
          differences,
          checkedAt: new Date().toISOString(),
          message: remoteMissing
            ? 'One or more Shopify subscriptions are still missing. Review the subscription errors and try restoration again.'
            : differences.length
              ? 'Shopify subscriptions exist but some topic or destination settings differ. Review the provider configuration.'
              : restoredCount > 0
                ? 'Missing Shopify subscriptions were recreated and verified.'
                : 'All Shopify subscriptions exist and match the FlowPilot topics and destination.',
        })
      } catch (error) {
        logger.error({ error, webhookId: params.id, action }, 'Shopify subscription reconciliation failed')
        return serverError(action === 'restore'
          ? 'Unable to restore missing Shopify subscriptions. Check the live Shopify state before retrying.'
          : 'Unable to check the live Shopify subscriptions. No provider settings were changed.')
      }
    }

    const endpointId = String(webhook.stripe_endpoint_id || '')
    const credentialId = String(webhook.stripe_credential_id || '')
    if (!endpointId || !credentialId) return serverError('Stripe endpoint management metadata is missing')
    const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
      supabaseAdmin.from(TABLES.credentials).select('encrypted_data')
        .eq('id', credentialId).eq('project_id', String(webhook.project_id)),
    )
    if (credentialError || typeof credential?.encrypted_data !== 'string') {
      return serverError('Stripe API credential is unavailable; reconnect it before reconciling endpoint state')
    }

    try {
      const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
      const apiKey = typeof credentialData.apiKey === 'string'
        ? credentialData.apiKey
        : typeof credentialData.api_key === 'string' ? credentialData.api_key : ''
      if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(apiKey)) {
        return serverError('Stored Stripe API credential is invalid')
      }

      const appUrl = process.env.NEXT_PUBLIC_APP_URL
      if (!appUrl) return serverError('NEXT_PUBLIC_APP_URL is not configured')
      const expectedUrl = new URL(`/api/webhooks/${encodeURIComponent(String(webhook.path))}`, appUrl).toString()
      const remote = await getStripeWebhookEndpoint(apiKey, endpointId)
      if (!remote) {
        await writeDomainAuditEvent(req, ctx, AUDIT_ACTIONS.STRIPE_WEBHOOK_RECONCILIATION_MISSING,
          'webhook', params.id, { provider: 'stripe', action, remoteMissing: true, differences: ['endpoint_missing_in_stripe'] })
        return ok({
          action,
          remoteMissing: true,
          drift: true,
          local: { isActive: webhook.is_active === true, eventTypes: Array.isArray(webhook.event_types) ? webhook.event_types : [], destinationUrl: expectedUrl },
          remote: null,
          differences: ['endpoint_missing_in_stripe'],
          message: action === 'restore'
            ? 'The endpoint was deleted in Stripe. Recreate the managed endpoint to restore delivery; its signing secret cannot be recovered.'
            : 'This endpoint no longer exists in Stripe. The FlowPilot record was preserved.',
        })
      }

      let localActive = webhook.is_active === true
      let localEvents = Array.isArray(webhook.event_types)
        ? webhook.event_types.filter((value): value is string => typeof value === 'string')
        : []

      if (action === 'import') {
        localActive = remote.status === 'enabled'
        localEvents = remote.enabled_events.includes('*') ? [] : [...new Set(remote.enabled_events)]
        const { data: persisted, error } = await supabaseAdmin.from(TABLES.webhooks)
          .update({ is_active: localActive, event_types: localEvents })
          .eq('id', params.id).eq('project_id', String(webhook.project_id))
          .select('id').maybeSingle()
        if (error || !persisted) {
          logger.error({ error, webhookId: params.id }, 'Failed to import Stripe endpoint settings into FlowPilot')
          return serverError('Stripe was read successfully, but FlowPilot could not save the imported settings')
        }
      } else if (action === 'restore') {
        await updateStripeWebhookEndpoint(apiKey, endpointId, {
          eventTypes: localEvents,
          isActive: localActive,
          url: expectedUrl,
        })
      }

      const checkedRemote = action === 'restore'
        ? await getStripeWebhookEndpoint(apiKey, endpointId)
        : remote
      if (!checkedRemote) {
        await writeDomainAuditEvent(req, ctx, AUDIT_ACTIONS.STRIPE_WEBHOOK_RECONCILIATION_MISSING,
          'webhook', params.id, { provider: 'stripe', action, remoteMissing: true, differences: ['endpoint_missing_in_stripe'] })
        return ok({
          action, remoteMissing: true, drift: true,
          local: { isActive: localActive, eventTypes: localEvents, destinationUrl: expectedUrl },
          remote: null, differences: ['endpoint_missing_in_stripe'],
          message: 'The Stripe endpoint disappeared during reconciliation. The FlowPilot record was preserved.',
        })
      }

      const differences: string[] = []
      if (checkedRemote.status !== (localActive ? 'enabled' : 'disabled')) differences.push('status')
      if (!sameEvents(localEvents, checkedRemote.enabled_events)) differences.push('event_types')
      if (checkedRemote.url !== expectedUrl) differences.push('destination_url')
      await writeDomainAuditEvent(req, ctx, action === 'import'
        ? AUDIT_ACTIONS.STRIPE_WEBHOOK_RECONCILIATION_IMPORTED
        : action === 'restore'
          ? AUDIT_ACTIONS.STRIPE_WEBHOOK_RECONCILIATION_RESTORED
          : AUDIT_ACTIONS.STRIPE_WEBHOOK_RECONCILIATION_CHECKED,
        'webhook', params.id, {
          provider: 'stripe',
          action,
          drift: differences.length > 0,
          differences,
          remoteStatus: checkedRemote.status,
          remoteEventCount: checkedRemote.enabled_events.length,
        })
      return ok({
        action,
        remoteMissing: false,
        drift: differences.length > 0,
        local: { isActive: localActive, eventTypes: localEvents, destinationUrl: expectedUrl },
        remote: { id: checkedRemote.id, status: checkedRemote.status, eventTypes: checkedRemote.enabled_events, destinationUrl: checkedRemote.url },
        differences,
        checkedAt: new Date().toISOString(),
        message: action === 'import'
          ? 'Stripe status and event subscriptions were imported. Destination URL remains controlled by the FlowPilot endpoint path.'
          : action === 'restore'
            ? (differences.length ? 'Stripe was updated, but some differences remain. Review the endpoint in Stripe.' : 'FlowPilot configuration was restored in Stripe.')
            : undefined,
      })
    } catch (error) {
      logger.error({ error, webhookId: params.id, action }, 'Stripe endpoint reconciliation failed')
      return serverError(action === 'restore'
        ? 'Unable to restore the Stripe endpoint configuration. Verify its live state before retrying.'
        : 'Unable to reconcile the live Stripe endpoint. No unconfirmed settings were applied.')
    }
  },
})

export const { POST } = handlers
