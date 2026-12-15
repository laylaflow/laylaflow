import { metaEndpointVerifyToken } from '@/services/webhook-signatures'
import crypto from 'node:crypto'
import { createHandlers, serverError, ok, badRequest, created, forbidden, parseValidatedPagination, paginatedResponse, getOrgProjectIds } from '@/lib/api-handler'
import { safeSingle } from '@/lib/safe-single'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { generateWebhookSecret } from '@/services/webhook-handler'
import { encryptCredential } from '@/services/credential-vault'
import { validateInput, CreateWebhookSchema } from '@/lib/validations'
import { requestLogger } from '@/lib/logger'
import { decryptCredentialAsync } from '@/services/credential-vault'
import { createStripeWebhookEndpoint } from '@/services/stripe-webhook-endpoints'
import { createShopifyWebhookSubscription, deleteShopifyWebhookSubscription } from '@/services/shopify-webhook-subscriptions'
import { createGitHubWebhookSubscription, deleteGitHubWebhookSubscription } from '@/services/github-webhook-subscriptions'
import { createTelegramWebhookSubscription, deleteTelegramWebhookSubscription, getTelegramBotIdentity, getTelegramWebhookSubscription } from '@/services/telegram-webhook-subscriptions'
import { registerWebhook, deletePayPalWebhook } from '@/services/webhook-registration'

const handlers = createHandlers({
  async GET(req, ctx, _params) {
    const log = requestLogger(req, ctx)
    const paginationResult = parseValidatedPagination(req, ['created_at', 'updated_at', 'last_triggered_at', 'path'])
    if ('error' in paginationResult) return badRequest(paginationResult.error)
    const pagination = paginationResult.data
    const page = pagination.page
    const pageSize = pagination.limit

    const projectIds = await getOrgProjectIds(ctx.orgId)
    if (projectIds.length === 0) {
      log.info('No projects found in org, returning empty list')
      return ok(paginatedResponse([], page, pageSize, 0))
    }

    let query = supabaseAdmin
      .from(TABLES.webhooks)
      .select('id, project_id, workflow_id, path, integration_id, signature_type, event_types, is_active, last_triggered_at, trigger_count, shopify_subscription_ids, github_hook_id, github_owner, github_repo, telegram_credential_id, telegram_bot_id, paypal_webhook_id, paypal_credential_id, paypal_sandbox, created_at, updated_at, projects!inner(org_id)', { count: 'exact' })
      .in('project_id', projectIds)
      .order(pagination.sortBy, { ascending: pagination.sort === 'asc' })
      .range((page - 1) * pageSize, page * pageSize - 1)

    if (pagination.search) query = query.ilike('path', `%${pagination.search}%`)

    const { data, count, error } = await query
    if (error) {
      log.error({ error }, 'Failed to fetch webhooks')
      return serverError('Failed to fetch webhooks')
    }

    const webhookRows = data || []
    const workflowIds = [...new Set(webhookRows.map((row) => String(row.workflow_id)).filter(Boolean))]
    const { data: workflowRows, error: workflowError } = workflowIds.length
      ? await supabaseAdmin.from(TABLES.workflows)
        .select('id, project_id, name, is_active, is_valid')
        .in('id', workflowIds)
        .in('project_id', projectIds)
      : { data: [], error: null }
    if (workflowError) {
      log.error({ error: workflowError }, 'Failed to load webhook workflow health')
      return serverError('Failed to load webhook workflow status')
    }
    const workflowById = new Map((workflowRows || []).map((workflow) => [String(workflow.id), workflow]))
    const enrichedRows = webhookRows.map((webhook) => ({
      ...webhook,
      workflow: workflowById.get(String(webhook.workflow_id)) || null,
    }))

    log.info({ page, pageSize, total: count }, 'Fetched webhooks with workflow health')
    return ok(paginatedResponse(enrichedRows, page, pageSize, count ?? 0))
  },

  async POST(req, ctx, _params) {
    if (ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Insufficient organization permissions')
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try {
      body = await req.json()
    } catch {
      return badRequest('Invalid JSON body')
    }

    const result = validateInput(CreateWebhookSchema, body)
    if ('error' in result) {
      log.warn({ issues: result.issues }, 'Webhook creation validation failed')
      return badRequest(result.error)
    }

    const { workflowId, projectId, path, provider, signingSecret, stripeCredentialId, shopifyCredentialId, githubCredentialId, githubOwner, githubRepo, telegramCredentialId, paypalCredentialId, paypalEnvironment, eventTypes } = result.data
    const normalizedEventTypes = [...new Set(eventTypes)]

    // Verify projectId belongs to caller's org (IDOR guard)
    const orgProjectIds = await getOrgProjectIds(ctx.orgId)
    if (!orgProjectIds.includes(projectId)) {
      log.warn({ projectId }, 'Project not found in organization')
      return forbidden('Project not found in your organization')
    }

    // Verify workflowId also belongs to the same org
    const { data: wf, error: wfError } = await safeSingle(
      supabaseAdmin
        .from(TABLES.workflows)
        .select('id, project_id, is_active, is_valid, projects!inner(org_id)')
        .eq('id', workflowId)
        .eq('projects.org_id', ctx.orgId),
    )
    if (wfError || !wf) {
      log.warn({ workflowId }, 'Workflow not found in organization')
      return forbidden('Workflow not found in your organization')
    }
    if ((wf.project_id as string) !== projectId) {
      log.warn({ workflowId, projectId, workflowProjectId: wf.project_id }, 'Workflow does not belong to requested project')
      return forbidden('Workflow does not belong to the requested project')
    }

    if (!wf.is_active) return badRequest('Webhook workflows must be active')
    if (!wf.is_valid) return badRequest('Webhook workflows must be valid')

    // AUDIT-FOLLOWUP fix: same Date.now()-collision issue as the credential
    // ID generation above — add a random suffix.
    const id = `wh-${crypto.randomUUID()}`
    const externalProvider = provider !== 'generic'
    let secret = provider === 'paypal' ? '' : provider === 'telegram' ? (signingSecret?.trim() || generateWebhookSecret()) : externalProvider ? signingSecret! : generateWebhookSecret()
    let stripeEndpointId: string | null = null
    let stripeCredentialIdToStore: string | null = null
    let shopifySubscriptionIds: string | null = null
    let shopifyCredentialIdToStore: string | null = null
    let githubHookId: number | null = null
    let githubCredentialIdToStore: string | null = null
    let githubOwnerToStore: string | null = null
    let githubRepoToStore: string | null = null
    let telegramCredentialIdToStore: string | null = null
    let telegramBotIdToStore: number | null = null
    let paypalWebhookId: string | null = null
    let paypalCredentialIdToStore: string | null = null
    let paypalSandboxToStore = false
    let paypalCredentialData: Record<string, unknown> | null = null
    let persistedEventTypes = normalizedEventTypes

    if (provider === 'stripe') {
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials)
          .select('id, project_id, integration_id, auth_type, encrypted_data')
          .eq('id', stripeCredentialId!)
          .eq('project_id', projectId)
          .eq('integration_id', 'stripe'),
      )
      if (credentialError || !credential || credential.auth_type !== 'api_key' || typeof credential.encrypted_data !== 'string') {
        return badRequest('Select a valid Stripe API-key credential belonging to this project')
      }
      let credentialData: Record<string, unknown>
      try {
        credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
      } catch (error) {
        log.error({ error, credentialId: stripeCredentialId }, 'Failed to decrypt Stripe API credential')
        return serverError('Unable to use the selected Stripe credential')
      }
      const apiKey = typeof credentialData.apiKey === 'string'
        ? credentialData.apiKey
        : typeof credentialData.api_key === 'string' ? credentialData.api_key : ''
      if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(apiKey)) {
        return badRequest('The selected Stripe credential does not contain a valid Stripe secret or restricted key')
      }
      const appUrl = process.env.NEXT_PUBLIC_APP_URL
      if (!appUrl) return serverError('NEXT_PUBLIC_APP_URL must be configured before registering Stripe endpoints')
      let endpointUrl: string
      try {
        const baseUrl = new URL(appUrl)
        if (process.env.NODE_ENV === 'production' && baseUrl.protocol !== 'https:') {
          return serverError('Stripe webhook registration requires an HTTPS NEXT_PUBLIC_APP_URL')
        }
        endpointUrl = new URL(`/api/webhooks/${encodeURIComponent(path)}`, baseUrl).toString()
      } catch {
        return serverError('NEXT_PUBLIC_APP_URL is not a valid absolute URL')
      }
      try {
        const remote = await createStripeWebhookEndpoint(apiKey, endpointUrl, normalizedEventTypes)
        stripeEndpointId = remote.id
        secret = remote.secret
        stripeCredentialIdToStore = String(credential.id)
      } catch (error) {
        log.error({ error, projectId, path }, 'Stripe webhook endpoint registration failed')
        return serverError(error instanceof Error ? error.message : 'Stripe endpoint registration failed')
      }
    }

    if (provider === 'shopify') {
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials)
          .select('id, project_id, integration_id, auth_type, encrypted_data')
          .eq('id', shopifyCredentialId!)
          .eq('project_id', projectId)
          .eq('integration_id', 'shopify'),
      )
      if (credentialError || !credential || credential.auth_type !== 'api_key' || typeof credential.encrypted_data !== 'string') {
        return badRequest('Select a valid Shopify API-key credential belonging to this project')
      }
      let credentialData: Record<string, unknown>
      try {
        credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
      } catch (error) {
        log.error({ error, credentialId: shopifyCredentialId }, 'Failed to decrypt Shopify API credential')
        return serverError('Unable to use the selected Shopify credential')
      }
      const apiToken = typeof credentialData.apiKey === 'string' ? credentialData.apiKey : ''
      const shopDomain = typeof credentialData.shop === 'string' ? credentialData.shop : ''
      if (!apiToken.trim() || apiToken.length > 1000 || !shopDomain.trim()) {
        return badRequest('The selected Shopify credential must contain an Admin API access token and shop domain')
      }
      const appUrl = process.env.NEXT_PUBLIC_APP_URL
      if (!appUrl) return serverError('NEXT_PUBLIC_APP_URL must be configured before registering Shopify subscriptions')
      let endpointUrl: string
      try {
        const baseUrl = new URL(appUrl)
        if (baseUrl.protocol !== 'https:') return serverError('Shopify webhook registration requires an HTTPS NEXT_PUBLIC_APP_URL')
        endpointUrl = new URL(`/api/webhooks/${encodeURIComponent(path)}`, baseUrl).toString()
      } catch {
        return serverError('NEXT_PUBLIC_APP_URL is not a valid absolute URL')
      }
      try {
        const remote = await createShopifyWebhookSubscription(apiToken, shopDomain, endpointUrl, normalizedEventTypes)
        shopifySubscriptionIds = remote.id
        persistedEventTypes = remote.eventTypes
        shopifyCredentialIdToStore = String(credential.id)
      } catch (error) {
        log.error({ error, projectId, path }, 'Shopify webhook subscription registration failed')
        return serverError(error instanceof Error ? error.message : 'Shopify subscription registration failed')
      }
    }

    if (provider === 'github') {
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials)
          .select('id, project_id, integration_id, auth_type, encrypted_data')
          .eq('id', githubCredentialId!)
          .eq('project_id', projectId)
          .eq('integration_id', 'github')
          .eq('auth_type', 'bearer_token'),
      )
      if (credentialError || !credential || typeof credential.encrypted_data !== 'string') {
        return badRequest('Select a valid GitHub bearer-token credential belonging to this project')
      }
      let credentialData: Record<string, unknown>
      try {
        credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
      } catch (error) {
        log.error({ error, credentialId: githubCredentialId }, 'Failed to decrypt GitHub API credential')
        return serverError('Unable to use the selected GitHub credential')
      }
      const token = typeof credentialData.token === 'string'
        ? credentialData.token
        : typeof credentialData.access_token === 'string'
          ? credentialData.access_token
          : typeof credentialData.accessToken === 'string' ? credentialData.accessToken : typeof credentialData.botToken === 'string' ? credentialData.botToken : ''
      if (!token.trim() || token.length > 2000) return badRequest('The selected GitHub credential does not contain a valid access token')
      const appUrl = process.env.NEXT_PUBLIC_APP_URL
      if (!appUrl) return serverError('NEXT_PUBLIC_APP_URL must be configured before registering GitHub hooks')
      let endpointUrl: string
      try {
        const baseUrl = new URL(appUrl)
        if (baseUrl.protocol !== 'https:') return serverError('GitHub webhook registration requires an HTTPS NEXT_PUBLIC_APP_URL')
        endpointUrl = new URL(`/api/webhooks/${encodeURIComponent(path)}`, baseUrl).toString()
      } catch {
        return serverError('NEXT_PUBLIC_APP_URL is not a valid absolute URL')
      }
      try {
        const remote = await createGitHubWebhookSubscription(token, githubOwner!, githubRepo!, endpointUrl, secret, normalizedEventTypes)
        githubHookId = remote.id
        persistedEventTypes = remote.events
        githubCredentialIdToStore = String(credential.id)
        githubOwnerToStore = githubOwner!
        githubRepoToStore = githubRepo!
      } catch (error) {
        log.error({ error, projectId, githubOwner, githubRepo }, 'GitHub webhook hook registration failed')
        return serverError(error instanceof Error ? error.message : 'GitHub hook registration failed')
      }
    }

    if (provider === 'telegram') {
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials)
          .select('id, project_id, integration_id, auth_type, encrypted_data')
          .eq('id', telegramCredentialId!)
          .eq('project_id', projectId)
          .eq('integration_id', 'telegram')
          .eq('auth_type', 'api_key'),
      )
      if (credentialError || !credential || typeof credential.encrypted_data !== 'string') {
        return badRequest('Select a valid Telegram bot credential belonging to this project')
      }
      const { data: existingBotHook, error: existingBotHookError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.webhooks).select('id')
          .eq('telegram_credential_id', String(credential.id)),
      )
      if (existingBotHookError) return serverError('Could not verify whether this Telegram bot already has a managed webhook')
      if (existingBotHook) return badRequest('This Telegram bot already has a managed webhook endpoint. Use a different bot token or delete the existing endpoint first.')
      let credentialData: Record<string, unknown>
      try {
        credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
      } catch (error) {
        log.error({ error, credentialId: telegramCredentialId }, 'Failed to decrypt Telegram bot credential')
        return serverError('Unable to use the selected Telegram credential')
      }
      const token = typeof credentialData.botToken === 'string'
        ? credentialData.botToken
        : typeof credentialData.apiKey === 'string' ? credentialData.apiKey : ''
      if (!token.trim()) return badRequest('The selected Telegram credential does not contain a bot token')
      let botIdentity: { id: number; username?: string }
      try {
        botIdentity = await getTelegramBotIdentity(token)
      } catch (error) {
        log.error({ error, credentialId: telegramCredentialId }, 'Failed to resolve Telegram bot identity')
        return badRequest('The selected Telegram credential does not contain a valid Telegram bot token')
      }
      const { data: existingBotIdentity, error: existingBotIdentityError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.webhooks).select('id')
          .eq('telegram_bot_id', botIdentity.id),
      )
      if (existingBotIdentityError) return serverError('Could not verify whether this Telegram bot already has a managed webhook')
      if (existingBotIdentity) return badRequest('This Telegram bot already has a managed LaylaFlow webhook, possibly through another saved credential. Delete the existing endpoint first.')
      telegramBotIdToStore = botIdentity.id
      const appUrl = process.env.NEXT_PUBLIC_APP_URL
      if (!appUrl) return serverError('NEXT_PUBLIC_APP_URL must be configured before registering Telegram webhooks')
      let endpointUrl: string
      try {
        const baseUrl = new URL(appUrl)
        if (baseUrl.protocol !== 'https:') return serverError('Telegram webhook registration requires an HTTPS NEXT_PUBLIC_APP_URL')
        endpointUrl = new URL(`/api/webhooks/${encodeURIComponent(path)}`, baseUrl).toString()
      } catch {
        return serverError('NEXT_PUBLIC_APP_URL is not a valid absolute URL')
      }
      try {
        const existingRemote = await getTelegramWebhookSubscription(token)
        if (existingRemote.url && existingRemote.url !== endpointUrl) {
          return badRequest('This Telegram bot already has a webhook URL outside this LaylaFlow endpoint. Remove that webhook in Telegram or use a different bot token before continuing.')
        }
        const remote = await createTelegramWebhookSubscription(token, endpointUrl, secret, normalizedEventTypes)
        persistedEventTypes = remote.allowedUpdates
        telegramCredentialIdToStore = String(credential.id)
      } catch (error) {
        log.error({ error, projectId, credentialId: telegramCredentialId }, 'Telegram webhook registration failed')
        return serverError(error instanceof Error ? error.message : 'Telegram webhook registration failed')
      }
    }

    if (provider === 'paypal') {
      const { data: credential, error: credentialError } = await safeSingle<Record<string, unknown>>(
        supabaseAdmin.from(TABLES.credentials)
          .select('id, project_id, integration_id, auth_type, encrypted_data')
          .eq('id', paypalCredentialId!)
          .eq('project_id', projectId)
          .eq('integration_id', 'paypal'),
      )
      if (credentialError || !credential || credential.auth_type !== 'api_key' || typeof credential.encrypted_data !== 'string') {
        return badRequest('Select a valid PayPal API-key credential belonging to this project')
      }
      try {
        const credentialData = await decryptCredentialAsync(String(credential.encrypted_data))
        paypalCredentialData = { ...credentialData, sandbox: paypalEnvironment === 'sandbox' }
      } catch (error) {
        log.error({ error, credentialId: paypalCredentialId }, 'Failed to decrypt PayPal app credential')
        return serverError('Unable to use the selected PayPal credential')
      }
      const credentialData = paypalCredentialData as Record<string, unknown>
      const clientId = String(credentialData.clientId || credentialData.client_id || credentialData.apiKey || '')
      const clientSecret = String(credentialData.clientSecret || credentialData.client_secret || '')
      if (!clientId || !clientSecret) return badRequest('The selected PayPal credential must contain both client ID and client secret')
      const appUrl = process.env.NEXT_PUBLIC_APP_URL
      if (!appUrl) return serverError('NEXT_PUBLIC_APP_URL must be configured before registering PayPal webhooks')
      let endpointUrl: string
      try {
        const baseUrl = new URL(appUrl)
        if (baseUrl.protocol !== 'https:') return serverError('PayPal webhook registration requires an HTTPS NEXT_PUBLIC_APP_URL')
        endpointUrl = new URL(`/api/webhooks/${encodeURIComponent(path)}`, baseUrl).toString()
      } catch {
        return serverError('NEXT_PUBLIC_APP_URL is not a valid absolute URL')
      }
      try {
        const remote = await registerWebhook({
          provider: 'paypal',
          webhookUrl: endpointUrl,
          secret: '',
          events: normalizedEventTypes,
          credentialData: paypalCredentialData,
        })
        if (!remote.success || !remote.endpointId) return serverError(remote.message || 'PayPal webhook registration failed')
        paypalWebhookId = remote.endpointId
        paypalCredentialIdToStore = String(credential.id)
        paypalSandboxToStore = paypalEnvironment === 'sandbox'
        persistedEventTypes = normalizedEventTypes
      } catch (error) {
        log.error({ error, projectId, path }, 'PayPal webhook registration failed')
        return serverError(error instanceof Error ? error.message : 'PayPal webhook registration failed')
      }
    }

    const { data, error } = await safeSingle(
      supabaseAdmin
        .from(TABLES.webhooks)
        .insert({
          id,
          workflow_id: workflowId,
          project_id: projectId,
          path,
          integration_id: provider === 'generic' ? null : provider,
          signature_type: provider === 'generic' ? 'hmac_sha256' : provider,
          event_types: persistedEventTypes,
          stripe_endpoint_id: stripeEndpointId,
          stripe_credential_id: stripeCredentialIdToStore,
          shopify_subscription_ids: shopifySubscriptionIds,
          shopify_credential_id: shopifyCredentialIdToStore,
          github_hook_id: githubHookId,
          github_credential_id: githubCredentialIdToStore,
          github_owner: githubOwnerToStore,
          github_repo: githubRepoToStore,
          telegram_credential_id: telegramCredentialIdToStore,
          telegram_bot_id: telegramBotIdToStore,
          paypal_webhook_id: paypalWebhookId,
          paypal_credential_id: paypalCredentialIdToStore,
          paypal_sandbox: paypalSandboxToStore,
          secret: null,
          secret_encrypted: provider === 'paypal' ? null : encryptCredential({ value: secret }),
          is_active: true,
        })
        .select('id, project_id, workflow_id, path, integration_id, signature_type, event_types, is_active, last_triggered_at, trigger_count, shopify_subscription_ids, github_hook_id, github_owner, github_repo, telegram_credential_id, telegram_bot_id, paypal_webhook_id, paypal_credential_id, paypal_sandbox, created_at, updated_at'),
    )

    if (error || !data) {
      log.error({ error, id }, 'Failed to create webhook')
      if (paypalWebhookId && paypalCredentialData) {
        try {
          await deletePayPalWebhook(paypalWebhookId, paypalCredentialData)
        } catch (rollbackError) {
          log.error({ rollbackError, paypalWebhookId }, 'Failed to roll back PayPal webhook after local persistence failure')
        }
      }
      if (shopifySubscriptionIds && shopifyCredentialIdToStore) {
        try {
          const { data: credential } = await safeSingle<Record<string, unknown>>(
            supabaseAdmin.from(TABLES.credentials).select('encrypted_data').eq('id', shopifyCredentialIdToStore).eq('project_id', projectId),
          )
          if (typeof credential?.encrypted_data === 'string') {
            const data = await decryptCredentialAsync(String(credential.encrypted_data))
            const token = typeof data.apiKey === 'string' ? data.apiKey : ''
            const shop = typeof data.shop === 'string' ? data.shop : ''
            if (token && shop) await deleteShopifyWebhookSubscription(token, shop, shopifySubscriptionIds)
          }
        } catch (rollbackError) {
          log.error({ rollbackError, shopifySubscriptionIds }, 'Failed to roll back Shopify subscriptions after local persistence failure')
        }
      }
      if (telegramCredentialIdToStore) {
        try {
          const { data: credential } = await safeSingle<Record<string, unknown>>(
            supabaseAdmin.from(TABLES.credentials).select('encrypted_data').eq('id', telegramCredentialIdToStore).eq('project_id', projectId),
          )
          const { data: winningEndpoint, error: winningEndpointError } = await safeSingle<Record<string, unknown>>(
            supabaseAdmin.from(TABLES.webhooks).select('path, secret_encrypted, event_types, telegram_credential_id')
              .eq('telegram_bot_id', telegramBotIdToStore),
          )
          if (winningEndpointError) throw new Error('Could not determine whether another Telegram endpoint won the bot identity reservation; preserving the remote webhook')
          if (typeof credential?.encrypted_data === 'string') {
            const data = await decryptCredentialAsync(String(credential.encrypted_data))
            const token = typeof data.botToken === 'string' ? data.botToken : typeof data.apiKey === 'string' ? data.apiKey : ''
            if (winningEndpoint && typeof winningEndpoint.path === 'string' && typeof winningEndpoint.secret_encrypted === 'string') {
              // A concurrent create may have won the unique bot-ID index after
              // this request changed Telegram's single webhook URL. Restore the
              // persisted endpoint using its own credential instead of deleting it.
              const winningCredentialId = String(winningEndpoint.telegram_credential_id || telegramCredentialIdToStore)
              const { data: winningCredential } = await safeSingle<Record<string, unknown>>(
                supabaseAdmin.from(TABLES.credentials).select('encrypted_data')
                  .eq('id', winningCredentialId).eq('project_id', projectId),
              )
              if (typeof winningCredential?.encrypted_data !== 'string') throw new Error('Winning Telegram bot credential is unavailable')
              const winningCredentialData = await decryptCredentialAsync(String(winningCredential.encrypted_data))
              const winningToken = typeof winningCredentialData.botToken === 'string' ? winningCredentialData.botToken : typeof winningCredentialData.apiKey === 'string' ? winningCredentialData.apiKey : ''
              const storedSecret = await decryptCredentialAsync(String(winningEndpoint.secret_encrypted))
              const winningSecret = typeof storedSecret.value === 'string' ? storedSecret.value : ''
              const winningEvents = Array.isArray(winningEndpoint.event_types)
                ? winningEndpoint.event_types.filter((value): value is string => typeof value === 'string')
                : []
              const appUrl = process.env.NEXT_PUBLIC_APP_URL
              if (winningToken && winningSecret && winningEvents.length && appUrl) {
                const winningUrl = new URL(`/api/webhooks/${encodeURIComponent(winningEndpoint.path)}`, appUrl).toString()
                await createTelegramWebhookSubscription(winningToken, winningUrl, winningSecret, winningEvents)
              } else {
                throw new Error('Winning Telegram webhook record is incomplete')
              }
            } else if (token) {
              await deleteTelegramWebhookSubscription(token)
            }
          }
        } catch (rollbackError) {
          log.error({ rollbackError, telegramCredentialId: telegramCredentialIdToStore }, 'Failed to reconcile Telegram webhook after local persistence failure')
        }
      }
      if (githubHookId && githubCredentialIdToStore && githubOwnerToStore && githubRepoToStore) {
        try {
          const { data: credential } = await safeSingle<Record<string, unknown>>(
            supabaseAdmin.from(TABLES.credentials).select('encrypted_data').eq('id', githubCredentialIdToStore).eq('project_id', projectId),
          )
          if (typeof credential?.encrypted_data === 'string') {
            const data = await decryptCredentialAsync(String(credential.encrypted_data))
            const token = typeof data.token === 'string' ? data.token : typeof data.access_token === 'string' ? data.access_token : typeof data.accessToken === 'string' ? data.accessToken : typeof data.botToken === 'string' ? data.botToken : ''
            if (token) await deleteGitHubWebhookSubscription(token, githubOwnerToStore, githubRepoToStore, githubHookId)
          }
        } catch (rollbackError) {
          log.error({ rollbackError, githubHookId }, 'Failed to roll back GitHub hook after local persistence failure')
        }
      }
      if (stripeEndpointId && stripeCredentialIdToStore) {
        try {
          const { data: credential } = await safeSingle<Record<string, unknown>>(
            supabaseAdmin.from(TABLES.credentials).select('encrypted_data').eq('id', stripeCredentialIdToStore).eq('project_id', projectId),
          )
          if (typeof credential?.encrypted_data === 'string') {
            const data = await decryptCredentialAsync(String(credential.encrypted_data))
            const key = typeof data.apiKey === 'string' ? data.apiKey : String(data.api_key || '')
            const { deleteStripeWebhookEndpoint } = await import('@/services/stripe-webhook-endpoints')
            await deleteStripeWebhookEndpoint(key, stripeEndpointId)
          }
        } catch (rollbackError) {
          log.error({ rollbackError, stripeEndpointId }, 'Failed to roll back Stripe endpoint after local persistence failure')
        }
      }
      return serverError('Failed to create webhook')
    }

    log.info({ id, projectId, workflowId, path }, 'Webhook created')
    // Provider secrets are supplied by the customer and must never be echoed back.
    // Generic HMAC secrets are generated by LaylaFlow and shown once.
    if (provider === 'meta') return created({ ...data, secretConfigured: true, metaVerifyToken: metaEndpointVerifyToken(secret, String(data.id)) })
    return created(provider === 'paypal' ? { ...data, secretConfigured: false } : externalProvider ? { ...data, secretConfigured: true } : { ...data, secret })
  },
})

export const { GET, POST } = handlers
