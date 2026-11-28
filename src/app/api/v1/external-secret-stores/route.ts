import crypto from 'node:crypto'
import { createHandlers, serverError, ok, badRequest, created, forbidden, parseValidatedPagination, paginatedResponse } from '@/lib/api-handler'
import { safeSingle } from '@/lib/safe-single'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { encryptCredential } from '@/services/credential-vault'
import { isExternalSecretProvider, type ExternalSecretProvider } from '@/services/external-secret-stores'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * POST /api/v1/external-secret-stores
 *
 * Create an org-scoped external secret store. The store binds a LaylaFlow
 * organization to an external secret vault (HashiCorp Vault, AWS Secrets
 * Manager, Doppler) so that LaylaFlow credentials can resolve from the
 * external store at workflow execution time rather than holding the
 * secret in the LaylaFlow database.
 *
 * The connection config (Vault token / AWS access key / Doppler service
 * token) is encrypted at rest with the same AES-GCM envelope used for
 * credentials. The decrypted values live only in worker memory for the
 * duration of one resolve call.
 *
 * Body:
 *   {
 *     name: string (1-200 chars),
 *     provider: 'hashicorp_vault' | 'aws_secrets_manager' | 'doppler',
 *     endpointUrl: string (https only, public network, max 500 chars),
 *     awsRegion?: string (required for aws_secrets_manager, max 80 chars),
 *     config: Record<string, unknown> (provider-specific; see service)
 *   }
 *
 * Owner/admin only. The store is org-scoped, so any project in the org
 * can reference it from a credential.
 */
const MAX_NAME_LENGTH = 200
const MAX_ENDPOINT_LENGTH = 500
const MAX_AWS_REGION_LENGTH = 80
const MAX_CONFIG_BYTES = 16 * 1024
const MAX_BODY_BYTES = 32 * 1024

const VAULT_CONFIG_FIELDS = new Set(['token', 'mount'])
const AWS_CONFIG_FIELDS = new Set(['accessKeyId', 'access_key_id', 'secretAccessKey', 'secret_access_key', 'sessionToken', 'session_token'])
const DOPPLER_CONFIG_FIELDS = new Set(['serviceToken', 'service_token'])

const handlers = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const paginationResult = parseValidatedPagination(req, ['created_at', 'updated_at', 'name'])
    if ('error' in paginationResult) return badRequest(paginationResult.error)
    const pagination = paginationResult.data
    const page = pagination.page
    const pageSize = pagination.limit

    let query = supabaseAdmin
      .from(TABLES.external_secret_stores)
      .select('id, org_id, name, provider, endpoint_url, aws_region, status, last_tested_at, last_error, created_by, created_at, updated_at', { count: 'exact' })
      .eq('org_id', ctx.orgId)
      .order(pagination.sortBy, { ascending: pagination.sort === 'asc' })
      .range((page - 1) * pageSize, page * pageSize - 1)

    if (pagination.search) query = query.ilike('name', `%${pagination.search}%`)

    const { data, count, error } = await query
    if (error) {
      log.error({ error }, 'Failed to fetch external secret stores')
      return serverError('Failed to fetch external secret stores')
    }
    log.info({ page, pageSize, total: count }, 'Fetched external secret stores')
    return ok(paginatedResponse(data || [], page, pageSize, count ?? 0))
  },

  async POST(req, ctx) {
    if (ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Insufficient organization permissions')
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, MAX_BODY_BYTES) } catch { return badRequest('Invalid or oversized JSON body') }

    const name = typeof body.name === 'string' ? body.name.trim() : ''
    const provider = typeof body.provider === 'string' ? body.provider : ''
    const endpointUrl = typeof body.endpointUrl === 'string' ? body.endpointUrl.trim() : ''
    const awsRegion = typeof body.awsRegion === 'string' ? body.awsRegion.trim() : ''
    const config = body.config

    if (!name || name.length > MAX_NAME_LENGTH) return badRequest('name is required and must be 1-200 characters')
    if (!isExternalSecretProvider(provider)) return badRequest('provider must be one of: hashicorp_vault, aws_secrets_manager, doppler')
    if (endpointUrl.length > MAX_ENDPOINT_LENGTH) return badRequest('endpointUrl must be at most 500 characters')
    if (endpointUrl && !endpointUrl.startsWith('https://')) return badRequest('endpointUrl must use the https scheme')
    if (awsRegion.length > MAX_AWS_REGION_LENGTH) return badRequest('awsRegion must be at most 80 characters')

    // Provider-specific config validation. The config object's shape
    // depends on the provider; the service layer enforces the deeper
    // invariants (token formats, required fields) at resolve time.
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      return badRequest('config is required and must be an object')
    }
    const configBytes = Buffer.byteLength(JSON.stringify(config), 'utf8')
    if (configBytes > MAX_CONFIG_BYTES) return badRequest('config exceeds the 16 KB limit')

    const configRecord = config as Record<string, unknown>
    const allowedFields = provider === 'hashicorp_vault' ? VAULT_CONFIG_FIELDS
      : provider === 'aws_secrets_manager' ? AWS_CONFIG_FIELDS
      : DOPPLER_CONFIG_FIELDS
    for (const key of Object.keys(configRecord)) {
      if (!allowedFields.has(key)) return badRequest(`config field '${key}' is not supported by provider '${provider}'`)
    }
    // Validate the required fields per provider so a malformed store is
    // rejected at the boundary, not at first resolve time.
    if (provider === 'hashicorp_vault') {
      if (typeof configRecord.token !== 'string' || !configRecord.token.trim()) {
        return badRequest('Vault store requires a non-empty string config.token')
      }
      if (configRecord.mount !== undefined && (typeof configRecord.mount !== 'string' || !/^[A-Za-z0-9_.\-:]{1,200}$/.test(configRecord.mount))) {
        return badRequest('Vault mount must be a string of 1-200 alphanumeric/_.-: characters')
      }
    } else if (provider === 'aws_secrets_manager') {
      if (typeof configRecord.accessKeyId !== 'string' && typeof configRecord.access_key_id !== 'string') {
        return badRequest('AWS store requires config.accessKeyId')
      }
      if (typeof configRecord.secretAccessKey !== 'string' && typeof configRecord.secret_access_key !== 'string') {
        return badRequest('AWS store requires config.secretAccessKey')
      }
      if (!awsRegion) return badRequest('AWS store requires awsRegion')
    } else if (provider === 'doppler') {
      if (typeof configRecord.serviceToken !== 'string' || !/^dp\.[A-Za-z0-9._-]{20,400}$/.test(configRecord.serviceToken)) {
        return badRequest('Doppler store requires a non-empty config.serviceToken matching the Doppler service token format')
      }
    }

    // AWS endpoints may be empty (use SDK default); Vault and Doppler
    // require an endpoint URL. For Vault, the LAYLAFLOW_VAULT_ADDR env
    // var is allowed as a fallback at resolve time, but the route still
    // requires either endpointUrl or that env to be set so the store
    // is testable without a runtime environment variable.
    if (provider !== 'aws_secrets_manager' && !endpointUrl && !(provider === 'hashicorp_vault' && process.env.LAYLAFLOW_VAULT_ADDR)) {
      return badRequest(`${provider} requires endpointUrl`)
    }
    if (provider === 'aws_secrets_manager' && endpointUrl && !endpointUrl.startsWith('https://secretsmanager.')) {
      // Allow custom endpoints for testing, but warn the user if the host
      // is not the canonical AWS Secrets Manager host. The route never
      // rejects based on hostname — the URL-safety layer enforces HTTPS
      // and public-network rules; this is just a sanity check.
      log.warn({ endpointUrl }, 'AWS Secrets Manager endpoint URL does not start with https://secretsmanager.')
    }

    const encrypted = encryptCredential(configRecord)
    const id = `ess-${crypto.randomUUID()}`
    const { data, error } = await safeSingle(
      supabaseAdmin
        .from(TABLES.external_secret_stores)
        .insert({
          id,
          org_id: ctx.orgId,
          name,
          provider: provider as ExternalSecretProvider,
          endpoint_url: endpointUrl,
          aws_region: awsRegion,
          encrypted_config: encrypted,
          status: 'active',
          created_by: ctx.userId,
        })
        .select('id, org_id, name, provider, endpoint_url, aws_region, status, last_tested_at, last_error, created_by, created_at, updated_at'),
    )
    if (error || !data) {
      log.error({ error, id }, 'Failed to create external secret store')
      // The unique index on (org_id, name) catches duplicate names.
      // Postgrest exposes the underlying Postgres SQLSTATE via .code.
      const errorCode = (error as { code?: string } | null)?.code
      if (errorCode === '23505') return badRequest('An external secret store with this name already exists in your organization')
      return serverError('Failed to create external secret store')
    }
    log.info({ id, orgId: ctx.orgId, name, provider }, 'External secret store created')
    return created(data)
  },
})

export const { GET, POST } = handlers
