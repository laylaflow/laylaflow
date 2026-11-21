import crypto from 'node:crypto'
import { createHandlers, serverError, ok, badRequest, created, forbidden, parseValidatedPagination, paginatedResponse, getOrgProjectIds } from '@/lib/api-handler'
import { safeSingle } from '@/lib/safe-single'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { encryptCredential } from '@/services/credential-vault'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import { validateConnectorHostFields } from '@/services/connectors/host-safety'
import { validateInput, CreateCredentialSchema } from '@/lib/validations'
import { requestLogger } from '@/lib/logger'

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
      .select('id, project_id, integration_id, name, auth_type, is_valid, last_tested_at, last_error, created_at', { count: 'exact' })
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

    const { projectId, integrationId, name, authType, data: credData } = result.data

    const manifest = loadIntegrationManifest(integrationId)
    if (!manifest) return badRequest('Unknown integration')
    if (!manifest.authTypes.includes(authType)) {
      return badRequest(`Authentication type '${authType}' is not supported by ${manifest.name}`)
    }
    // OAuth credentials are created only by the provider callback. Accepting
    // arbitrary OAuth token fields from a browser would bypass provider state
    // validation and make credential creation a secret-injection primitive.
    if (authType === 'oauth2') {
      return badRequest('OAuth credentials must be created through the Connect flow')
    }
    const credentialData = { ...(credData as Record<string, unknown>) }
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
    const requiredFields: Record<string, string[]> = {
      api_key: ['apiKey', 'api_key'],
      bearer_token: ['token', 'access_token'],
      basic_auth: ['username', 'password'],
    }
    const fields = requiredFields[authType] || []
    for (const field of fields) {
      if (typeof credentialData[field] === 'string' && String(credentialData[field]).trim()) continue
      // For aliases, accept either representation.
      if (field === 'apiKey' && typeof credentialData.api_key === 'string' && credentialData.api_key.trim()) continue
      if (field === 'api_key' && typeof credentialData.apiKey === 'string' && credentialData.apiKey.trim()) continue
      if (field === 'token' && typeof credentialData.access_token === 'string' && credentialData.access_token.trim()) continue
      if (field === 'access_token' && typeof credentialData.token === 'string' && credentialData.token.trim()) continue
      return badRequest(`Credential field '${field}' is required`)
    }

    // Verify projectId belongs to caller's org
    const orgProjectIds = await getOrgProjectIds(ctx.orgId)
    if (!orgProjectIds.includes(projectId)) {
      log.warn({ projectId }, 'Project not found in organization')
      return forbidden('Project not found in your organization')
    }

    const encrypted = encryptCredential(credentialData)
    // AUDIT-FOLLOWUP fix: a bare Date.now() ID can collide if two
    // credentials are created in the same millisecond (e.g. a batch
    // import script), silently overwriting one insert with another.
    // Add a random suffix, matching the id scheme already used for
    // executions elsewhere in this codebase (execution-engine.ts).
    const id = `cred-${crypto.randomUUID()}`

    const { data, error } = await safeSingle(
      supabaseAdmin
        .from(TABLES.credentials)
        .insert({
          id,
          project_id: projectId,
          integration_id: integrationId,
          name,
          auth_type: authType,
          encrypted_data: encrypted,
          is_valid: false,
        })
        .select('id, project_id, integration_id, name, auth_type, is_valid, last_tested_at, last_error, created_at'),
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
