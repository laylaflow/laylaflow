import crypto from 'node:crypto'
import { createHandlers, serverError, ok, badRequest, created, forbidden, parseValidatedPagination, paginatedResponse, getOrgProjectIds } from '@/lib/api-handler'
import { safeSingle } from '@/lib/safe-single'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { encryptCredential } from '@/services/credential-vault'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { validateConnectorHostFields } from '@/services/connectors/host-safety'
import { validateInput, CreateCredentialSchema } from '@/lib/validations'
import { requestLogger } from '@/lib/logger'

function tokenExpiryIso(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const milliseconds = value > 1_000_000_000_000 ? value : value > 1_000_000_000 ? value * 1000 : 0
    return milliseconds > 0 ? new Date(milliseconds).toISOString() : null
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
  }
  return null
}

const handlers = createHandlers({
  async GET(req, ctx, _params) {
    const log = requestLogger(req, ctx)
    const paginationResult = parseValidatedPagination(req, ['created_at', 'last_tested_at', 'name'])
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
      .from(TABLES.credentials)
      .select('id, project_id, integration_id, name, auth_type, is_valid, last_tested_at, last_error, token_expires_at, expiry_alert_sent_7d, expiry_alert_sent_24h, last_token_refresh_at, token_refresh_error, external_store_id, external_secret_path, created_at', { count: 'exact' })
      .in('project_id', projectIds)
      .order(pagination.sortBy, { ascending: pagination.sort === 'asc' })
      .range((page - 1) * pageSize, page * pageSize - 1)

    if (pagination.search) query = query.ilike('name', `%${pagination.search}%`)

    const { data, count, error } = await query
    if (error) {
      log.error({ error }, 'Failed to fetch credentials')
      return serverError('Failed to fetch credentials')
    }

    log.info({ page, pageSize, total: count }, 'Fetched credentials')
    return ok(paginatedResponse(data || [], page, pageSize, count ?? 0))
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

    const result = validateInput(CreateCredentialSchema, body)
    if ('error' in result) {
      log.warn({ issues: result.issues }, 'Credential creation validation failed')
      return badRequest(result.error)
    }

    const { projectId, integrationId, name, authType, data: credData, externalStoreId, externalSecretPath, externalFieldMap } = result.data
    const hasExternalStore = Boolean(externalStoreId && externalSecretPath)

    const manifest = loadIntegrationManifest(integrationId)
    if (!manifest) return badRequest('Unknown integration')
    if (!manifest.authTypes.includes(authType)) {
      return badRequest(`Authentication type '${authType}' is not supported by ${manifest.name}`)
    }
    const credentialValues = (credData || {}) as Record<string, unknown>
    if (integrationId === 'datadog' && authType === 'api_key') {
      const apiKey = String(credentialValues.apiKey ?? '').trim()
      const appKey = String(credentialValues.appKey ?? credentialValues.app_key ?? credentialValues.password ?? '').trim()
      if (!apiKey || !appKey) return badRequest('Datadog requires both an API key and an application key')
    }
    if (integrationId === 'crisp' && authType === 'api_key') {
      const combined = String(credentialValues.apiKey ?? '')
      const separator = combined.indexOf(':')
      const hasPair = (String(credentialValues.identifier ?? credentialValues.username ?? '').trim() && String(credentialValues.key ?? credentialValues.password ?? '').trim())
        || (separator > 0 && separator < combined.length - 1)
      if (!hasPair) return badRequest('Crisp requires a token identifier and key. Enter them as identifier:key in the API key field.')
      const tier = String(credentialValues.tier ?? 'website')
      if (!['website', 'plugin'].includes(tier)) return badRequest('Crisp token tier must be website or plugin')
    }
    // Managed OAuth credentials must come from the signed state/callback flow.
    // A small set of connectors explicitly supports bring-your-own OAuth apps;
    // those credentials require the complete manifest-declared client/refresh
    // fields and are refreshed by the provider connector itself.
    if (authType === 'oauth2') {
      const values = credData as Record<string, unknown>
      if (!manifest.supportsManualOAuth) {
        return badRequest('OAuth credentials must be created through the Connect flow')
      }
      const missing = manifest.inputFields.filter(field => field.required && !String(values[field.name] ?? '').trim()).map(field => field.label)
      if (missing.length > 0) return badRequest(`Missing required OAuth app fields: ${missing.join(', ')}`)
      const hasClientId = String(values.clientId ?? values.client_id ?? '').trim().length > 0
      const hasClientSecret = String(values.clientSecret ?? values.client_secret ?? '').trim().length > 0
      const hasRefreshToken = String(values.refreshToken ?? values.refresh_token ?? '').trim().length > 0
      const hasAccountId = String(values.accountId ?? values.account_id ?? '').trim().length > 0
      if (!hasClientId || !hasClientSecret || (!hasRefreshToken && !hasAccountId)) {
        return badRequest('Bring-your-own OAuth requires a client ID, client secret, and either a refresh token or account ID')
      }
    }

    // Verify projectId belongs to caller's org
    const orgProjectIds = await getOrgProjectIds(ctx.orgId)
    if (!orgProjectIds.includes(projectId)) {
      log.warn({ projectId }, 'Project not found in organization')
      return forbidden('Project not found in your organization')
    }

    // External secret store reference path: when a credential is bound
    // to an external store, the engine resolves the secret from that
    // store at workflow execution time. No `data` is required in this
    // mode; the encrypted_data column is left empty. The store must
    // belong to the same org as the project — verified here at creation
    // time and again at resolve time so a re-keyed store cannot leak
    // across orgs.
    let externalStoreIdToStore: string | null = null
    let externalSecretPathToStore: string = ''
    let externalFieldMapToStore: Record<string, string> = {}
    let encrypted = ''
    let tokenExpiresAtToStore: string | null = null
    if (hasExternalStore) {
      const { data: storeRow, error: storeError } = await safeSingle(
        supabaseAdmin
          .from(TABLES.external_secret_stores)
          .select('id, org_id, status')
          .eq('id', String(externalStoreId)),
      )
      if (storeError) {
        log.error({ error: storeError, externalStoreId }, 'External secret store lookup failed during credential creation')
        return serverError('Could not verify the external secret store')
      }
      if (!storeRow) return badRequest('External secret store not found')
      const storeOrgId = String((storeRow as Record<string, unknown>).org_id || '')
      const { data: projectRow, error: projectError } = await safeSingle(
        supabaseAdmin.from(TABLES.projects).select('org_id').eq('id', projectId),
      )
      if (projectError || !projectRow) {
        return serverError('Could not verify the project organization')
      }
      const projectOrgId = String((projectRow as Record<string, unknown>).org_id || '')
      if (storeOrgId !== projectOrgId) {
        log.warn({ externalStoreId, storeOrgId, projectOrgId }, 'Cross-org external secret store reference during credential creation')
        return forbidden('External secret store does not belong to this project\'s organization')
      }
      const storeStatus = String((storeRow as Record<string, unknown>).status || 'active')
      if (storeStatus === 'disabled') return badRequest('External secret store is disabled; re-enable it before binding credentials')
      externalStoreIdToStore = String(externalStoreId)
      externalSecretPathToStore = String(externalSecretPath).trim()
      if (!externalSecretPathToStore || externalSecretPathToStore.length > 1000) {
        return badRequest('externalSecretPath must be 1-1000 characters')
      }
      if (externalFieldMap && typeof externalFieldMap === 'object') {
        externalFieldMapToStore = externalFieldMap as Record<string, string>
      }
      // In external-store mode, encrypted_data is intentionally empty;
      // the engine never consults it. Set a marker so the audit log and
      // the GET route can distinguish self-contained credentials from
      // external-store-bound ones at a glance.
      encrypted = ''
    } else {
      // Self-contained credential path: encrypt the data the user
      // supplied. The validation above guarantees `data` is non-empty
      // in this branch.
      const credentialData = { ...(credData as Record<string, unknown>) }
      tokenExpiresAtToStore = tokenExpiryIso(credentialData.expires_at)
      const pricingScopeFields = ['trustedPricingRegion', 'trustedPricingTier', 'trustedPricingRateType'] as const
      const hasPricingScope = pricingScopeFields.some((field) => credentialData[field] !== undefined && credentialData[field] !== null && credentialData[field] !== '')
      if (hasPricingScope && (!['openai', 'anthropic', 'gemini'].includes(integrationId) || authType !== 'api_key')) {
        return badRequest('Trusted AI pricing scope is supported only on OpenAI, Anthropic or Gemini API-key credentials')
      }
      for (const field of pricingScopeFields) {
        const value = credentialData[field]
        if (value === undefined || value === null || value === '') {
          delete credentialData[field]
          continue
        }
        if (typeof value !== 'string' || !value.trim() || value.trim().length > 80 || /[\u0000-\u001f\u007f]/.test(value)) {
          return badRequest(`${field} must be a safe non-empty string of at most 80 characters`)
        }
        credentialData[field] = value.trim()
      }
      if (['openai', 'anthropic', 'gemini'].includes(integrationId) && 'base_url' in credentialData) {
        return badRequest('Custom AI base URLs are not supported for managed credentials')
      }
      // Host-like fields (shop, site, account, dc, subdomain, store URL) become part of the request
      // URL that carries this credential, so a value that points elsewhere is refused at save time.
      const hostFieldError = validateConnectorHostFields(integrationId, credentialData)
      if (hostFieldError) return badRequest(hostFieldError)
      const missingManifestFields = manifest.inputFields.filter(field => field.required && !String(credentialData[field.name] ?? '').trim())
      if (missingManifestFields.length > 0) return badRequest(`Missing required integration fields: ${missingManifestFields.map(field => field.label).join(', ')}`)
      const requiredFields: Record<string, string[]> = {
        api_key: ['apiKey', 'api_key'],
        bearer_token: ['token', 'access_token'],
        basic_auth: ['username', 'password'],
      }
      // Plaid and Personio authenticate with a required provider client ID/secret
      // pair rather than a static API key. Their manifests declare the pair as
      // required; do not force users to enter an unrelated dummy apiKey as well.
      const hasRequiredClientCredentialPair = manifest.inputFields.some(field => field.name === 'clientId' && field.required)
        && manifest.inputFields.some(field => field.name === 'clientSecret' && field.required)
        && typeof credentialData.clientId === 'string' && credentialData.clientId.trim().length > 0
        && typeof credentialData.clientSecret === 'string' && credentialData.clientSecret.trim().length > 0
      const fields = hasRequiredClientCredentialPair && authType === 'api_key'
        ? []
        : (requiredFields[authType] || [])
      for (const field of fields) {
        if (typeof credentialData[field] === 'string' && String(credentialData[field]).trim()) continue
        // For aliases, accept either representation.
        if (field === 'apiKey' && typeof credentialData.api_key === 'string' && credentialData.api_key.trim()) continue
        if (field === 'api_key' && typeof credentialData.apiKey === 'string' && credentialData.apiKey.trim()) continue
        if (field === 'token' && typeof credentialData.access_token === 'string' && credentialData.access_token.trim()) continue
        if (field === 'access_token' && typeof credentialData.token === 'string' && credentialData.token.trim()) continue
        return badRequest(`Credential field '${field}' is required`)
      }
      encrypted = encryptCredential(credentialData)
    }
    // AUDIT-FOLLOWUP fix: a bare Date.now() ID can collide if two
    // credentials are created in the same millisecond (e.g. a batch
    // import script), silently overwriting one insert with another.
    // Add a random suffix, matching the id scheme already used for
    // executions elsewhere in this codebase (execution-engine.ts).
    const id = `cred-${crypto.randomUUID()}`

    const insertRow: Record<string, unknown> = {
      id,
      project_id: projectId,
      integration_id: integrationId,
      name,
      auth_type: authType,
      encrypted_data: encrypted,
      is_valid: false,
      token_expires_at: tokenExpiresAtToStore,
      expiry_alert_sent_7d: false,
      expiry_alert_sent_24h: false,
      last_token_refresh_at: null,
      token_refresh_error: null,
    }
    if (externalStoreIdToStore) {
      insertRow.external_store_id = externalStoreIdToStore
      insertRow.external_secret_path = externalSecretPathToStore
      insertRow.external_field_map = externalFieldMapToStore
    }

    const { data, error } = await safeSingle(
      supabaseAdmin
        .from(TABLES.credentials)
        .insert(insertRow)
        .select('id, project_id, integration_id, name, auth_type, is_valid, last_tested_at, last_error, token_expires_at, expiry_alert_sent_7d, expiry_alert_sent_24h, last_token_refresh_at, token_refresh_error, external_store_id, external_secret_path, created_at'),
    )

    if (error || !data) {
      log.error({ error, id }, 'Failed to create credential')
      return serverError('Failed to create credential')
    }

    log.info({ id, projectId, name, authType }, 'Credential created')
    return created(data)
  },
})

export const { GET, POST } = handlers
