import { isMetaOAuthKey, isMetaTokenRevoked, META_RECONNECT_MESSAGE } from '@/services/meta-oauth'
import { gateAiModel, gateEmbeddingModel } from './ai-model-gate'
import { openAiSamplingParams } from '@/services/node-executors/shared'
import { fetchWithoutRedirects } from './connectors/http-client'
import { publicHttpsBaseUrl } from './connectors/host-safety'
import crypto from 'node:crypto'
import { decryptCredentialAsync, isTokenExpiringSoon, encryptCredential } from './credential-vault'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { loadIntegrationManifest, normalizeIntegrationOperationInput } from './connector-sdk'
import { safeSingle } from '@/lib/safe-single'
import { executeOperation, testConnection } from './connectors/registry'
import type { ConnectorContext } from './connectors/types'
import { getOAuthProvider, ensureValidToken, OAuthProviderError } from './connectors/oauth-providers'
import { getCircuitBreaker } from './circuit-breaker'
import logger from '@/lib/logger'
import { reserveAiRunBudget, finalizeAiRunBudget, extractAiUsageDetails, type AiUsageDetails } from './ai-budget'
import { normalizeAiModelId } from './ai-models'
import { assertManagedConnectionAllowed } from './managed-connections'

import { readBoundedJson } from '@/services/http-utils'
import { assertLoopbackHttpUrl } from '@/lib/url-safety'
/**
 * Extra credential fields connectors read from ctx.auth beyond the common
 * token/key/username/password set: bring-your-own-app OAuth values (QuickBooks,
 * Xero, Zoom, Dropbox), tenant/realm/shop/site identifiers and M-Pesa shortcode
 * values. An explicit whitelist: only these named string/number fields are
 * copied, so a credential can never smuggle arbitrary keys into a connector.
 */
export const CONNECTOR_CREDENTIAL_FIELDS = [
  'clientId', 'client_id', 'clientSecret', 'client_secret', 'refreshToken', 'refresh_token',
  'realmId', 'realm_id', 'tenantId', 'tenant_id', 'accountId', 'account_id',
  'shop', 'site', 'shortcode', 'passkey',
  // Social providers: account/page IDs selected on the credential are forwarded to their runtime adapters.
  'page_id', 'pageId', 'instagram_account_id', 'instagramAccountId', 'open_id',
  // Field aliases read by the Tier 2/3 connectors
  'account', 'subdomain', 'environment', 'sandbox', 'region', 'dc', 'demo',
  'project_token', 'service_account_id', 'service_account_secret',
  // Twilio Voice connector reads account_sid/auth_token alongside the basic_auth username/password.
  'account_sid', 'auth_token',
  // Razorpay connector reads key_id/key_secret alongside the api_key/password fields.
  'key_id', 'key_secret',
  // Monnify connector: contract code alongside the api_key and secret_key fields.
  'contract_code',
  // WooCommerce connector reads consumer_key/consumer_secret alongside the basic_auth fields.
  'consumer_key', 'consumer_secret',
  // Wave-5 connectors
  'domain', // Mailgun sending domain
  'url', // GitLab self-hosted URL alias
  'plaid_client_id', 'plaid_secret', // Plaid connector fallback aliases
  'profile_id', 'profileId', // Wise connector reads profile_id/profileId
  'secret_key', // Amplitude reads secret_key alongside the basic_auth password
  'property_id', // GA4 fallback alias for property_id (some users paste it on the credential)
  // Wave-6 connectors
  'cloud_name', // Cloudinary cloud name (admin/upload API base URL identifier)
  'store_hash', // BigCommerce store hash (URL path identifier, alias of shop)
  // Wave-7 connectors
  'phone_number_id', // WhatsApp Business Cloud sender phone number id
  'waba_id', // WhatsApp Business Account id (template/phone-number endpoints)
  'project_id', // PostHog numeric project id
  'host', // PostHog data residency (us/eu cloud domain)
  'organization_id', // Zoho Books organization id
  // Wave-6 polling providers need provider-specific credential metadata.
  'apiId', 'api_id', 'apiToken', 'api_token',
  'siteId', 'site_id', 'siteUrl', 'service_role',
  // Wave-8 connectors
  'workspace_id', // Split workspace id (admin console)
  'appKey', 'app_key', 'identifier', 'tier', // Datadog app key and Crisp token pair metadata
  'database', // Odoo database name
  'sslMode', // Postgres TLS verification mode (verify | no-verify)
  'baseUrl', // User-hosted connector API base URL (validated before use)
  'instance_url', 'instanceUrl', // Salesforce org URL returned with the OAuth token (host-checked before use)
] as const

export function pickConnectorCredentialFields(data: Record<string, unknown>): Record<string, string> {
  const picked: Record<string, string> = {}
  for (const field of CONNECTOR_CREDENTIAL_FIELDS) {
    const value = data[field]
    if ((typeof value === 'string' && value) || typeof value === 'number') picked[field] = String(value)
  }
  return picked
}

/**
 * Lets a connector save values it rotated during a call (Xero and QuickBooks issue a NEW refresh
 * token on every refresh; the old one soon stops working). Merges only the named string fields
 * into the stored, encrypted credential. A failed save is logged and never fails the call — the
 * old token is still valid for a grace period.
 */
export function credentialFieldPersister(credentialId: string, data: Record<string, unknown>) {
  return async (fields: Record<string, string>): Promise<void> => {
    const allowed = Object.entries(fields).filter(([key, value]) => (CONNECTOR_CREDENTIAL_FIELDS as readonly string[]).includes(key) && typeof value === 'string' && value)
    if (allowed.length === 0) return
    try {
      const { data: current } = await supabaseAdmin.from(TABLES.credentials).select('encrypted_data').eq('id', credentialId).single()
      const base = current?.encrypted_data ? await decryptCredentialAsync(String(current.encrypted_data)) : { ...data }
      const merged = { ...base, ...Object.fromEntries(allowed) }
      const { error } = await supabaseAdmin.from(TABLES.credentials).update({ encrypted_data: encryptCredential(merged) }).eq('id', credentialId)
      if (error) throw error
    } catch (error) {
      logger.warn({ credentialId, error }, 'Could not persist a connector-rotated credential value')
    }
  }
}

/** A credential that carries its own OAuth app values refreshes itself inside its connector. */
export function hasSelfManagedOAuth(data: Record<string, unknown>): boolean {
  const id = data.clientId ?? data.client_id
  const secret = data.clientSecret ?? data.client_secret
  return typeof id === 'string' && id.length > 0 && typeof secret === 'string' && secret.length > 0
}

/**
 * Decrypt a stored credential and, for OAuth2, refresh it when it is expiring
 * (lock-guarded so two workers never rotate the same refresh token). Shared by
 * executeIntegrationOperation and the event-trigger poller so every path that
 * spends a credential refreshes it the same way.
 */
export type FreshCredentialResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: string; code?: string; retryable?: boolean }

export async function loadFreshCredentialData(
  cred: { id: unknown; auth_type: unknown; encrypted_data: unknown },
  providerKey: string,
): Promise<FreshCredentialResult> {
  let decryptedData: Record<string, unknown>
  try {
    decryptedData = await decryptCredentialAsync(cred.encrypted_data as string)
  } catch {
    return { ok: false, error: 'Failed to decrypt credential', code: 'CREDENTIAL_DECRYPT_FAILED', retryable: false }
  }

  // Auto-refresh OAuth2 tokens before execution
  // Facebook Page tokens do not expire and carry no refresh token; they are reconnected, never refreshed.
  if (cred.auth_type === 'oauth2' && decryptedData.never_expires !== true) {
    const expiresAt = decryptedData.expires_at ? Number(decryptedData.expires_at) : null
    if (isTokenExpiringSoon(expiresAt, 300)) {
      const provider = getOAuthProvider(providerKey)
      const storesAccessToken = Boolean(decryptedData.access_token || decryptedData.token)
      // A credential with its own client id/secret and no access token is bring-your-own-app even where the
      // platform also has a provider for that service (Google, say): the platform's client cannot refresh it.
      if ((!provider || !storesAccessToken) && hasSelfManagedOAuth(decryptedData)) {
        // Bring-your-own-app credential (client id/secret stored on the credential): the connector
        // exchanges its refresh token or client credentials on every call, so there is no platform
        // provider to ask and nothing for the platform to refresh.
        return { ok: true, data: decryptedData }
      }
      if (!provider) {
        return { ok: false, error: 'OAuth provider cannot refresh this credential; reconnect it before execution', code: 'OAUTH_REFRESH_UNSUPPORTED', retryable: false }
      }
      if (!decryptedData.refresh_token || typeof decryptedData.refresh_token !== 'string' || !decryptedData.refresh_token.trim()) {
        return { ok: false, error: 'OAuth credential is expired or expiring and has no refresh token; reconnect it before execution', code: 'OAUTH_REFRESH_REQUIRED', retryable: false }
      }
      {
        const ownerId = crypto.randomUUID()
        let acquired = false
        try {
          const { data: lockAcquired } = await supabaseAdmin.rpc('try_acquire_credential_refresh_lock', {
            p_credential_id: String(cred.id),
            p_owner_id: ownerId,
            p_ttl_seconds: 90,
          })
          acquired = Boolean(lockAcquired)
          if (!acquired) {
            // Another worker owns the provider refresh. Poll briefly until the
            // durable credential reflects the rotated token; never send a
            // known-expiring token merely because another worker is slow.
            let refreshedByPeer = false
            for (let attempt = 0; attempt < 12; attempt++) {
              await new Promise(resolve => setTimeout(resolve, 250))
              const { data: current } = await supabaseAdmin
                .from(TABLES.credentials)
                .select('encrypted_data')
                .eq('id', cred.id)
                .single()
              if (!current?.encrypted_data) continue
              decryptedData = await decryptCredentialAsync(String(current.encrypted_data))
              const peerExpiry = Number(decryptedData.expires_at)
              if (!isTokenExpiringSoon(Number.isFinite(peerExpiry) ? peerExpiry : null, 300)) {
                refreshedByPeer = true
                break
              }
            }
            if (!refreshedByPeer) return { ok: false, error: 'Token refresh is already in progress', code: 'REFRESH_IN_PROGRESS', retryable: true }
          } else {
            const { data: current } = await supabaseAdmin
              .from(TABLES.credentials)
              .select('encrypted_data')
              .eq('id', cred.id)
              .single()
            if (current?.encrypted_data) decryptedData = await decryptCredentialAsync(String(current.encrypted_data))

            const latestExpiresAt = Number(decryptedData.expires_at)
            if (isTokenExpiringSoon(Number.isFinite(latestExpiresAt) ? latestExpiresAt : null, 300)) {
              const result = await ensureValidToken(
                provider,
                String(decryptedData.access_token || decryptedData.token || ''),
                typeof decryptedData.refresh_token === 'string' ? decryptedData.refresh_token : null,
                Number.isFinite(latestExpiresAt) ? latestExpiresAt : null,
              )
              decryptedData.access_token = result.accessToken
              decryptedData.token = result.accessToken
              decryptedData.refresh_token = result.refreshToken || decryptedData.refresh_token
              decryptedData.expires_at = Date.now() + result.expiresIn * 1000

              const encrypted = encryptCredential(decryptedData)
              const { error: persistError } = await supabaseAdmin
                .from(TABLES.credentials)
                .update({ encrypted_data: encrypted, is_valid: true, last_tested_at: new Date().toISOString(), last_error: null })
                .eq('id', cred.id)
              if (persistError) throw persistError
            }
          }
        } catch (err) {
          if (err instanceof OAuthProviderError && err.providerCode === 'invalid_grant') {
            const reconnectMessage = 'OAuth refresh token was rejected or revoked; reconnect this integration'
            const { error: invalidationError } = await supabaseAdmin
              .from(TABLES.credentials)
              .update({ is_valid: false, last_error: reconnectMessage })
              .eq('id', cred.id)
            if (invalidationError) {
              logger.error({ credentialId: cred.id, error: invalidationError }, 'Failed to persist revoked OAuth credential state')
              return { ok: false, error: 'OAuth refresh token was rejected; credential state could not be updated', code: 'OAUTH_CREDENTIAL_STATE_UPDATE_FAILED', retryable: false }
            }
            return { ok: false, error: reconnectMessage, code: 'OAUTH_REAUTH_REQUIRED', retryable: false }
          }
          logger.warn({ credentialId: cred.id, provider: providerKey, error: err }, 'OAuth token refresh failed')
          return { ok: false, error: 'Token refresh failed', code: 'OAUTH_REFRESH_FAILED', retryable: false }
        } finally {
          if (acquired) {
            await supabaseAdmin.rpc('release_credential_refresh_lock', { p_credential_id: String(cred.id), p_owner_id: ownerId })
          }
        }
      }
    }
  }
  return { ok: true, data: decryptedData }
}

/**
 * Unified integration execution manager.
 * 
 * Flow:
 *   1. Load credential → decrypt
 *   2. If OAuth2, auto-refresh if expiring
 *   3. Build ConnectorContext
 *   4. Dispatch to connector registry (or inline handlers for Slack/OpenAI/Anthropic)
 *   5. Return result
 */

export async function executeIntegrationOperation(
  credentialId: string,
  operation: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  expectedScope?: { projectId: string; integrationId: string; requireValid?: boolean; orgId?: string },
): Promise<{ data: unknown; error?: string; code?: string; retryable?: boolean }> {
  let credentialQuery = supabaseAdmin
    .from(TABLES.credentials)
    .select('id, integration_id, auth_type, encrypted_data, project_id, is_valid, projects!inner(org_id)')
    .eq('id', credentialId)
  if (expectedScope?.projectId) credentialQuery = credentialQuery.eq('project_id', expectedScope.projectId)
  if (expectedScope?.orgId) credentialQuery = credentialQuery.eq('projects.org_id', expectedScope.orgId)
  const { data: credential } = await safeSingle(credentialQuery)

  if (!credential) {
    return { data: null, error: 'Credential not found' }
  }

  const cred = credential as Record<string, unknown>
  if (expectedScope && (String(cred.project_id) !== expectedScope.projectId || String(cred.integration_id) !== expectedScope.integrationId || (expectedScope.requireValid && cred.is_valid !== true))) {
    return { data: null, error: 'Credential scope or validity changed before execution', code: 'CREDENTIAL_SCOPE_CHANGED', retryable: false }
  }

  // Managed connections: when the org has designated this app, every step and
  // agent tool must run on the pinned company connection. Fail closed beside
  // the scope check so a policy breach is a typed, non-retryable denial.
  if (expectedScope?.orgId) {
    const managed = await assertManagedConnectionAllowed(expectedScope.orgId, String(cred.integration_id), String(cred.id))
    if (!managed.ok) {
      return { data: null, error: managed.error, code: 'MANAGED_CONNECTION_REQUIRED', retryable: false }
    }
  }
  const manifest = loadIntegrationManifest(cred.integration_id as string)
  if (!manifest) {
    return { data: null, error: 'Integration not found' }
  }

  const opDef = manifest.operations.find(o => o.key === operation)
  if (!opDef) {
    return { data: null, error: `Operation '${operation}' not found for ${manifest.name}` }
  }

  const submittedInput = input || {}
  const normalizedInput = normalizeIntegrationOperationInput(opDef, submittedInput)
  if (!normalizedInput.ok) return { data: null, error: normalizedInput.error, code: 'INVALID_INPUT', retryable: false }
  const inputRecord = normalizedInput.input
  if (inputRecord.baseUrl !== undefined) {
    const safeBaseUrl = publicHttpsBaseUrl(inputRecord.baseUrl)
    if (!safeBaseUrl) return { data: null, error: 'baseUrl must be a public https:// URL', code: 'INVALID_CONNECTOR_BASE_URL', retryable: false }
    inputRecord.baseUrl = safeBaseUrl
  }
  if (manifest.key === 'openai' && operation === 'chat_completion' && typeof inputRecord.model === 'string') inputRecord.model = normalizeAiModelId('openai', inputRecord.model)
  if (manifest.key === 'anthropic' && operation === 'message' && typeof inputRecord.model === 'string') inputRecord.model = normalizeAiModelId('anthropic', inputRecord.model)
  for (const field of opDef.inputs) {
    const value = opDef.runtimeInputMode === 'payload' ? submittedInput[field.name] : inputRecord[field.name]
    if (field.required && (value === undefined || value === null || value === '')) {
      return { data: null, error: `Missing required input: ${field.name}`, code: 'INVALID_INPUT', retryable: false }
    }
    if (value === undefined || value === null) continue
    const matchesType =
      (field.type === 'string' && typeof value === 'string') ||
      (field.type === 'number' && typeof value === 'number' && Number.isFinite(value)) ||
      (field.type === 'boolean' && typeof value === 'boolean') ||
      (field.type === 'object' && typeof value === 'object' && !Array.isArray(value)) ||
      (field.type === 'array' && Array.isArray(value)) ||
      field.type === 'select'
    if (!matchesType) return { data: null, error: `Invalid input type for ${field.name}`, code: 'INVALID_INPUT', retryable: false }
    if (field.options && !field.options.includes(String(value))) {
      return { data: null, error: `Invalid value for ${field.name}`, code: 'INVALID_INPUT', retryable: false }
    }
    if (field.type === 'number' && /^(amount|max_tokens|max_results|max_keys|limit)$/.test(field.name) && (Number(value) < 0 || Number(value) > 1_000_000)) {
      return { data: null, error: `Invalid numeric range for ${field.name}`, code: 'INVALID_INPUT', retryable: false }
    }
  }

  const fresh = await loadFreshCredentialData(cred as { id: unknown; auth_type: unknown; encrypted_data: unknown }, manifest.key)
  if (!fresh.ok) {
    const { ok: _ok, ...failure } = fresh
    return { data: null, ...failure }
  }
  const decryptedData = fresh.data
  if (decryptedData.baseUrl !== undefined) {
    const safeBaseUrl = publicHttpsBaseUrl(decryptedData.baseUrl)
    if (!safeBaseUrl) return { data: null, error: 'Stored connector baseUrl is not a public https:// URL; update the credential', code: 'INVALID_CONNECTOR_BASE_URL', retryable: false }
    decryptedData.baseUrl = safeBaseUrl
  }

  // Build connector context
  const ctx: ConnectorContext = {
    auth: {
      type: (cred.auth_type as 'none' | 'oauth2' | 'api_key' | 'basic_auth' | 'bearer_token') || 'api_key',
      accessToken: String(decryptedData.access_token || decryptedData.token || ''),
      apiKey: String(decryptedData.api_key || decryptedData.apiKey || ''),
      botToken: String(decryptedData.bot_token || ''),
      username: String(decryptedData.username || ''),
      password: String(decryptedData.password || ''),
      ...pickConnectorCredentialFields(decryptedData),
    },
    env: { SALESFORCE_INSTANCE_URL: process.env.SALESFORCE_INSTANCE_URL, S3_TEST_BUCKET: process.env.S3_TEST_BUCKET },
    signal,
    persistCredentialFields: credentialFieldPersister(String(cred.id), decryptedData),
  }

  const aiOperation = getMeteredAiOperation(manifest.key, operation, inputRecord)
  if (aiOperation && !expectedScope?.orgId) {
    return { data: null, error: 'AI operation requires organization budget context; request was blocked', code: 'AI_BUDGET_CONTEXT_REQUIRED', retryable: false }
  }

  let budgetRunId: string | null = null
  let reservedTokens = 0
  if (aiOperation) {
    if (aiOperation.requestedTokens > 327680) {
      return { data: null, error: 'AI operation exceeds the maximum metered request size; split the input or lower max_tokens', code: 'AI_BUDGET_REQUEST_TOO_LARGE', retryable: false }
    }
    budgetRunId = `integration-ai:${crypto.randomUUID()}`
    reservedTokens = aiOperation.requestedTokens
    {
      const gate = aiOperation.kind === 'completion'
        ? await gateAiModel({ orgId: expectedScope!.orgId!, provider: aiOperation.provider, model: aiOperation.model, estimatedInputTokens: aiOperation.estimatedInputTokens, maxOutputTokens: aiOperation.maxOutputTokens, task: 'integration' })
        : await gateEmbeddingModel({ orgId: expectedScope!.orgId!, provider: aiOperation.provider, model: aiOperation.model, estimatedTokens: reservedTokens })
      if (!gate.ok) return { data: null, error: gate.message, code: gate.code, retryable: false }
    }
    try {
      const reservation = await reserveAiRunBudget(expectedScope!.orgId!, budgetRunId, reservedTokens, {
        operation: `integration:${manifest.key}.${operation}`,
        provider: aiOperation.provider,
        model: aiOperation.model,
      })
      if (!reservation.allowed) {
        return { data: null, error: reservation.message ?? `Daily AI token budget reached (${reservation.used_tokens} of ${reservation.daily_limit} tokens reserved or used)`, code: reservation.reason === 'monthly_plan' ? 'AI_PLAN_LIMIT_REACHED' : 'AI_DAILY_BUDGET_EXCEEDED', retryable: false }
      }
    } catch (error) {
      logger.error({ orgId: expectedScope!.orgId, operation: `${manifest.key}.${operation}`, error }, 'AI integration budget reservation failed')
      return { data: null, error: 'AI usage budget is unavailable; the provider request was blocked', code: 'AI_BUDGET_UNAVAILABLE', retryable: false }
    }
  }

  const execute = async (): Promise<{ data: unknown; error?: string; code?: string; retryable?: boolean; status?: number; retryAfterMs?: number }> => {
    // Try the connector registry first.
    const result = await executeOperation(manifest.key, operation, ctx, inputRecord)
    if (result.error && result.error.includes('No connector implementation')) {
      // Fall back to inline handlers for Slack send_message, OpenAI chat_completion, and Anthropic message.
      return await getCircuitBreaker(`integration:${manifest.key}`).execute(
        `integration:${manifest.key}`,
        async () => {
          const response = await executeInline(manifest.key, operation, ctx, inputRecord, decryptedData)
          if (response.error && response.retryable) throw new Error(response.error)
          return response
        },
      ).catch((error) => ({
        data: null,
        error: error instanceof Error ? error.message : 'Integration operation failed',
        code: 'INTEGRATION_PROVIDER_ERROR',
        retryable: true,
      }))
    }
    if (result.error && isMetaOAuthKey(manifest.key) && isMetaTokenRevoked(result.status, result.error)) {
      // A revoked Page token never recovers by retrying: flag the connection so the Reconnect button appears.
      await supabaseAdmin.from(TABLES.credentials).update({ is_valid: false, last_error: META_RECONNECT_MESSAGE }).eq('id', cred.id)
      logger.warn({ credentialId: cred.id, integration: manifest.key }, 'Meta token rejected; connection marked for reconnect')
      return { data: null, error: META_RECONNECT_MESSAGE, code: 'OAUTH_REAUTH_REQUIRED', retryable: false, status: result.status }
    }
    return { data: result.data, error: result.error, code: result.code, retryable: result.retryable, status: result.status, retryAfterMs: result.retryAfterMs }
  }

  if (!aiOperation || !budgetRunId || !expectedScope?.orgId) return execute()
  let providerResult: Awaited<ReturnType<typeof execute>> | null = null
  try {
    const result = await execute()
    providerResult = result
    if (result.error) {
      await finalizeAiRunBudget(expectedScope.orgId, budgetRunId, reservedTokens, 'failed')
      return result
    }
    const usage = extractMeteredAiUsage(manifest.key, operation, result.data, decryptedData)
    const chargedTokens = usage.details.usageReported === false ? reservedTokens : usage.actualTokens
    await finalizeAiRunBudget(expectedScope.orgId, budgetRunId, chargedTokens, 'completed', usage.details)
    return result
  } catch (error) {
    // A successful provider response is an irreversible fact even when the
    // accounting write fails. Keep its output and leave the reservation
    // pending for the durable reconciliation worker; marking it failed here
    // could release budget and make a caller repeat a completed request.
    if (!providerResult || providerResult.error) {
      try { await finalizeAiRunBudget(expectedScope.orgId, budgetRunId, reservedTokens, 'failed') }
      catch (finalizeError) { logger.error({ orgId: expectedScope.orgId, budgetRunId, finalizeError }, 'Could not preserve AI integration reservation after failure') }
    }
    logger.error({ orgId: expectedScope.orgId, budgetRunId, error }, 'Metered AI integration operation failed')
    return {
      data: providerResult && !providerResult.error ? providerResult.data : null,
      error: 'AI provider operation or usage finalization failed; do not retry automatically',
      code: 'AI_USAGE_FINALIZATION_FAILED',
      retryable: false,
    }
  }
}

interface MeteredAiOperation { provider: 'openai' | 'anthropic' | 'local'; model: string; requestedTokens: number; estimatedInputTokens: number; maxOutputTokens: number; kind: 'completion' | 'embedding' }

function getMeteredAiOperation(integrationKey: string, operation: string, input: Record<string, unknown>): MeteredAiOperation | null {
  if (integrationKey === 'openai' && operation === 'embedding') {
    const text = typeof input.input === 'string' ? input.input : ''
    const model = String(input.model || 'text-embedding-3-small')
    if (!text || text.length > 200_000) return { provider: process.env.LAYLAFLOW_LOCAL_AI_BASE_URL ? 'local' : 'openai', model, kind: 'embedding', requestedTokens: 327681, estimatedInputTokens: 327681, maxOutputTokens: 0 }
    const estimatedInputTokens = Math.max(1, Math.ceil(text.length * 1.5))
    return { provider: process.env.LAYLAFLOW_LOCAL_AI_BASE_URL ? 'local' : 'openai', model, kind: 'embedding', requestedTokens: estimatedInputTokens, estimatedInputTokens, maxOutputTokens: 0 }
  }
  if ((integrationKey === 'openai' && operation === 'chat_completion') || (integrationKey === 'anthropic' && operation === 'message')) {
    const provider = integrationKey === 'openai' && process.env.LAYLAFLOW_LOCAL_AI_BASE_URL ? 'local' : integrationKey as 'openai' | 'anthropic'
    const model = normalizeAiModelId(integrationKey, String(input.model || (integrationKey === 'openai' ? 'gpt-4o' : 'claude-sonnet-5-5')))
    const messages = Array.isArray(input.messages) ? input.messages : []
    const serializedChars = JSON.stringify(messages).length
    const maxTokens = input.max_tokens === undefined ? 2048 : Number(input.max_tokens)
    if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 128_000) return { provider, model, kind: 'completion', requestedTokens: 327681, estimatedInputTokens: 0, maxOutputTokens: 128_001 }
    if (input.max_tokens === undefined) input.max_tokens = maxTokens
    const estimatedInputTokens = Math.max(1, Math.ceil(serializedChars / 3))
    return { provider, model, kind: 'completion', requestedTokens: estimatedInputTokens + maxTokens, estimatedInputTokens, maxOutputTokens: maxTokens }
  }
  return null
}

function extractMeteredAiUsage(
  integrationKey: string,
  operation: string,
  data: unknown,
  credentialConfig: Record<string, unknown> = {},
): { actualTokens: number; details: AiUsageDetails } {
  const record = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {}
  const usage = record.usage && typeof record.usage === 'object' && !Array.isArray(record.usage) ? record.usage as Record<string, unknown> : {}
  const isEmbedding = integrationKey === 'openai' && operation === 'embedding'
  const inputValue = isEmbedding ? (usage.total_tokens ?? usage.prompt_tokens) : integrationKey === 'anthropic' ? usage.input_tokens : usage.prompt_tokens
  const outputValue = isEmbedding ? 0 : integrationKey === 'anthropic' ? usage.output_tokens : usage.completion_tokens
  const inputTokens = Number(inputValue)
  const outputTokens = Number(outputValue)
  const cacheDetails = extractAiUsageDetails({
    ...record,
    provider: integrationKey,
    allowServerPricingScopeFallback: false,
    trustedPricingRegion: credentialConfig.trustedPricingRegion,
    trustedPricingTier: credentialConfig.trustedPricingTier,
    trustedPricingRateType: credentialConfig.trustedPricingRateType,
    usage,
  })
  const usageReported = Number.isSafeInteger(inputTokens) && inputTokens >= 0 && Number.isSafeInteger(outputTokens) && outputTokens >= 0 && (inputValue !== undefined && inputValue !== null) && cacheDetails.usageReported !== false
  const cacheRead = cacheDetails.cacheReadInputTokens || 0
  const cacheWrite5m = cacheDetails.cacheWrite5mInputTokens || 0
  const cacheWrite1h = cacheDetails.cacheWrite1hInputTokens || 0
  const cacheWrite30m = cacheDetails.cacheWrite30mInputTokens || 0
  const cacheWrite12h = cacheDetails.cacheWrite12hInputTokens || 0
  const meteredTotal = usageReported ? BigInt(inputTokens) + BigInt(outputTokens) + (integrationKey === 'anthropic' ? BigInt(cacheRead) + BigInt(cacheWrite5m) + BigInt(cacheWrite1h) : 0n) : null
  const actualTokens = meteredTotal !== null && meteredTotal <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(meteredTotal) : 0
  const finalUsageReported = usageReported && meteredTotal !== null && meteredTotal <= BigInt(Number.MAX_SAFE_INTEGER)
  const providerRequestIds = [...(Array.isArray(record.providerRequestIds) ? record.providerRequestIds : []), record.id, record.responseId].filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200 && !/[\u0000-\u001f\u007f]/.test(id))
  return {
    actualTokens,
    details: { inputTokens: finalUsageReported ? inputTokens : null, outputTokens: finalUsageReported ? outputTokens : null, cacheReadInputTokens: cacheRead, cacheWrite5mInputTokens: cacheWrite5m, cacheWrite1hInputTokens: cacheWrite1h, cacheWrite30mInputTokens: cacheWrite30m, cacheWrite12hInputTokens: cacheWrite12h, usageReported: finalUsageReported, providerRequestIds: [...new Set(providerRequestIds)].slice(0, 5), pricingRegion: cacheDetails.pricingRegion, pricingTier: cacheDetails.pricingTier, pricingRateType: cacheDetails.pricingRateType, allowServerPricingScopeFallback: false },
  }
}

async function refreshOAuthCredentialForTest(credentialId: string, cred: Record<string, unknown>, decryptedData: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (cred.auth_type !== 'oauth2') return decryptedData
  const provider = getOAuthProvider(String(cred.integration_id || ''))
  const refreshToken = String(decryptedData.refresh_token || '')
  if (!provider || !refreshToken) return decryptedData
  const rawExpiry = Number(decryptedData.expires_at)
  if (!isTokenExpiringSoon(Number.isFinite(rawExpiry) ? rawExpiry : null, 300)) return decryptedData

  const ownerId = crypto.randomUUID()
  const { data: acquired } = await supabaseAdmin.rpc('try_acquire_credential_refresh_lock', { p_credential_id: credentialId, p_owner_id: ownerId, p_ttl_seconds: 90 })
  if (!acquired) {
    await new Promise(resolve => setTimeout(resolve, 300))
    const { data: current } = await supabaseAdmin.from(TABLES.credentials).select('encrypted_data').eq('id', credentialId).single()
    return current?.encrypted_data ? decryptCredentialAsync(String(current.encrypted_data)) : decryptedData
  }

  try {
    const { data: current } = await supabaseAdmin.from(TABLES.credentials).select('encrypted_data').eq('id', credentialId).single()
    const latest = current?.encrypted_data ? await decryptCredentialAsync(String(current.encrypted_data)) : decryptedData
    const latestExpiry = Number(latest.expires_at)
    if (!isTokenExpiringSoon(Number.isFinite(latestExpiry) ? latestExpiry : null, 300)) return latest
    const result = await ensureValidToken(provider, String(latest.access_token || latest.token || ''), String(latest.refresh_token || ''), Number.isFinite(latestExpiry) ? latestExpiry : null)
    const updated = { ...latest, access_token: result.accessToken, token: result.accessToken, refresh_token: result.refreshToken || latest.refresh_token, expires_at: Date.now() + result.expiresIn * 1000 }
    const { error } = await supabaseAdmin.from(TABLES.credentials).update({ encrypted_data: encryptCredential(updated), is_valid: true, last_tested_at: new Date().toISOString(), last_error: null }).eq('id', credentialId)
    if (error) throw error
    return updated
  } finally {
    await supabaseAdmin.rpc('release_credential_refresh_lock', { p_credential_id: credentialId, p_owner_id: ownerId })
  }
}

/**
 * Test a credential by calling the connector's testConnection method.
 */
export async function testCredential(
  credentialId: string,
): Promise<{ success: boolean; error?: string }> {
  const { data: credential } = await safeSingle(
    supabaseAdmin.from(TABLES.credentials)
      .select('id, integration_id, auth_type, encrypted_data, project_id, is_valid')
      .eq('id', credentialId),
  )

  if (!credential) {
    return { success: false, error: 'Credential not found' }
  }

  const cred = credential as Record<string, unknown>
  let decryptedData: Record<string, unknown>
  try {
    decryptedData = await decryptCredentialAsync(cred.encrypted_data as string)
  } catch {
    return { success: false, error: 'Failed to decrypt credential' }
  }

  try {
    decryptedData = await refreshOAuthCredentialForTest(String(cred.id), cred, decryptedData)
  } catch {
    return { success: false, error: 'OAuth credential refresh failed' }
  }

  const ctx: ConnectorContext = {
    auth: {
      type: (cred.auth_type as 'oauth2' | 'api_key' | 'basic_auth' | 'bearer_token') || 'api_key',
      accessToken: String(decryptedData.access_token || decryptedData.token || ''),
      apiKey: String(decryptedData.api_key || decryptedData.apiKey || ''),
      botToken: String(decryptedData.bot_token || ''),
      username: String(decryptedData.username || ''),
      password: String(decryptedData.password || ''),
      ...pickConnectorCredentialFields(decryptedData),
    },
    env: { SALESFORCE_INSTANCE_URL: process.env.SALESFORCE_INSTANCE_URL, S3_TEST_BUCKET: process.env.S3_TEST_BUCKET },
    persistCredentialFields: credentialFieldPersister(String(cred.id), decryptedData),
  }

  const probe = await testConnection(cred.integration_id as string, ctx)
  if (probe.ok) {
    await supabaseAdmin
      .from(TABLES.credentials)
      .update({ is_valid: true, last_tested_at: new Date().toISOString(), last_error: null })
      .eq('id', cred.id)
    return { success: true }
  }

  // Fallback test for inline-only connectors (Slack, OpenAI, Anthropic)
  const inlineTest = await getCircuitBreaker(`integration-test:${String(cred.integration_id)}`).execute(
    `integration-test:${String(cred.integration_id)}`,
    async () => {
      const ok = await testInline(cred.integration_id as string, ctx)
      if (!ok) throw new Error('Integration credential test failed')
      return true
    },
  ).catch(() => false)
  if (inlineTest) {
    await supabaseAdmin
      .from(TABLES.credentials)
      .update({ is_valid: true, last_tested_at: new Date().toISOString(), last_error: null })
      .eq('id', cred.id)
    return { success: true }
  }

  const probeReason = probe.reason ? `Connection test failed: ${probe.reason}` : 'Connection test failed'
  await supabaseAdmin
    .from(TABLES.credentials)
    .update({ is_valid: false, last_error: probeReason })
    .eq('id', cred.id)
  return { success: false, error: probeReason }
}

// ─── Inline handlers for Slack, OpenAI, Anthropic ───

async function executeInline(
  integrationKey: string,
  operation: string,
  ctx: ConnectorContext,
  input: Record<string, unknown>,
  _decryptedData: Record<string, unknown>,
): Promise<{ data: unknown; error?: string; code?: string; retryable?: boolean }> {
  try {
    if (integrationKey === 'slack' && operation === 'send_message') {
      const token = ctx.auth.botToken || ctx.auth.accessToken
      if (!token) return { data: null, error: 'Slack bot token not configured', code: 'MISSING_CREDENTIALS' }
      const response = await fetchWithoutRedirects('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          channel: input.channel,
          text: input.text,
          blocks: input.blocks,
          // Reply in a thread when the message timestamp of the parent is given.
          ...(typeof input.thread_ts === 'string' && input.thread_ts.trim() ? { thread_ts: input.thread_ts.trim() } : {}),
          ...(input.reply_broadcast === true ? { reply_broadcast: true } : {}),
        }),
        signal: ctx.signal ?? AbortSignal.timeout(15000),
      })
      const data = await readBoundedJson(response) as Record<string, unknown>
      if (!data.ok) {
        const reason = typeof data.error === 'string' ? data.error : ''
        if (response.status >= 500) {
          return {
            data: null,
            error: 'Slack did not return a definitive send result. The message may have been accepted; reconcile the channel before retrying.',
            code: 'PROVIDER_OUTCOME_UNKNOWN',
            retryable: false,
          }
        }
        return { data: null, error: reason ? `Slack API error: ${reason}` : 'Slack API error', code: 'SLACK_API_ERROR', retryable: response.status === 429 || reason === 'ratelimited' }
      }
      return { data: { messageId: data.ts, channelId: data.channel, sent: true } }
    }

    if (integrationKey === 'openai' && operation === 'chat_completion') {
      const token = ctx.auth.apiKey
      if (!token) return { data: null, error: 'OpenAI API key not configured', code: 'MISSING_CREDENTIALS' }
      const configuredLocalUrl = process.env.LAYLAFLOW_LOCAL_AI_BASE_URL
      const localBase = configuredLocalUrl ? assertLoopbackHttpUrl(configuredLocalUrl) : null
      const baseUrl = localBase
        ? `${localBase.origin}${localBase.pathname.replace(/\/+$/, '')}`
        : 'https://api.openai.com'
      const endpoint = localBase ? `${baseUrl}/chat/completions` : `${baseUrl}/v1/chat/completions`
      const response = await fetchWithoutRedirects(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify((() => {
          const model = String(input.model || 'gpt-4o')
          const sampling = openAiSamplingParams(model, Number(input.max_tokens), Number(input.temperature))
          // Only send what the caller set; the helper picks the parameter names the model accepts.
          if (input.max_tokens === undefined) { delete sampling.max_tokens; delete sampling.max_completion_tokens }
          if (input.temperature === undefined) delete sampling.temperature
          return { model, messages: input.messages, ...sampling }
        })()),
        signal: ctx.signal ?? AbortSignal.timeout(300000)
      })
      const data = await readBoundedJson(response) as Record<string, unknown>
      if (!response.ok) {
        if (response.status >= 500) {
          return { data: null, error: 'OpenAI did not return a definitive completion result; reconcile provider usage before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false }
        }
        return { data: null, error: 'OpenAI API request failed', code: 'OPENAI_API_ERROR', retryable: response.status === 429 }
      }
      const choice = (data.choices as unknown[])?.[0] as Record<string, unknown> | undefined
      const msg = choice?.message as Record<string, unknown> | undefined
      const providerRequestIds = [data.id, response.headers.get('x-request-id')].filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200)
      return { data: { id: data.id, text: msg?.content || '', usage: data.usage, providerRequestIds: [...new Set(providerRequestIds)] } }
    }

    if (integrationKey === 'anthropic' && operation === 'message') {
      const token = ctx.auth.apiKey
      if (!token) return { data: null, error: 'Anthropic API key not configured', code: 'MISSING_CREDENTIALS' }
      const baseUrl = 'https://api.anthropic.com'
      const response = await fetchWithoutRedirects(`${baseUrl}/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': token, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: input.model || 'claude-sonnet-5-5', max_tokens: input.max_tokens || 2048, messages: input.messages }),
        signal: ctx.signal ?? AbortSignal.timeout(300000)
      })
      const data = await readBoundedJson(response) as Record<string, unknown>
      if (!response.ok) {
        if (response.status >= 500) {
          return { data: null, error: 'Anthropic did not return a definitive message result; reconcile provider usage before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false }
        }
        return { data: null, error: 'Anthropic API request failed', code: 'ANTHROPIC_API_ERROR', retryable: response.status === 429 }
      }
      const content = data.content as Array<Record<string, unknown>> || []
      return { data: { text: content.map(c => c.text || '').join(''), usage: data.usage } }
    }

    return { data: null, error: `No implementation for ${integrationKey}.${operation}` }
  } catch (err) {
    // All inline provider calls above are POSTs. A transport exception cannot
    // prove whether the provider accepted the request or incurred usage.
    return {
      data: null,
      error: 'The provider request ended without a definitive result. Reconcile provider state or usage before retrying.',
      code: 'PROVIDER_OUTCOME_UNKNOWN',
      retryable: false,
    }
  }
}

async function testInline(
  integrationKey: string,
  ctx: ConnectorContext,
): Promise<boolean> {
  try {
    if (integrationKey === 'slack') {
      const token = ctx.auth.botToken || ctx.auth.accessToken
      if (!token) return false
      const r = await fetchWithoutRedirects('https://slack.com/api/auth.test', { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) })
      const data = await readBoundedJson(r) as Record<string, unknown>
      return !!data.ok
    }
    if (integrationKey === 'openai') {
      if (!ctx.auth.apiKey) return false
      const r = await fetchWithoutRedirects('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${ctx.auth.apiKey}` }, signal: AbortSignal.timeout(10000) })
      return r.ok
    }
    if (integrationKey === 'anthropic') {
      if (!ctx.auth.apiKey) return false
      const r = await fetchWithoutRedirects('https://api.anthropic.com/v1/models', { headers: { 'x-api-key': ctx.auth.apiKey, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(10000) })
      return r.ok
    }
    if (integrationKey === 'gemini') {
      if (!ctx.auth.apiKey) return false
      // Header, not a ?key= query parameter, matching the AI Agent node so the key stays out of URL logs.
      const r = await fetchWithoutRedirects('https://generativelanguage.googleapis.com/v1beta/models', { headers: { 'x-goog-api-key': ctx.auth.apiKey }, signal: AbortSignal.timeout(10000) })
      return r.ok
    }
    return false
  } catch {
    return false
  }
}
