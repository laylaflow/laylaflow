import { createHandlers, serverError, ok, badRequest, notFound, forbidden, requireOrgRole, verifyOrgAccess } from '@/lib/api-handler'
import { safeSingle } from '@/lib/safe-single'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { encryptCredential } from '@/services/credential-vault'
import { isExternalSecretProvider, type ExternalSecretProvider } from '@/services/external-secret-stores'
import { readBoundedRequestJson } from '@/services/http-utils'
import { credentialCache } from '@/services/credential-cache'
import { requestLogger } from '@/lib/logger'

const MAX_NAME_LENGTH = 200
const MAX_ENDPOINT_LENGTH = 500
const MAX_AWS_REGION_LENGTH = 80
const MAX_CONFIG_BYTES = 16 * 1024
const MAX_BODY_BYTES = 32 * 1024

const VAULT_CONFIG_FIELDS = new Set(['token', 'mount'])
const AWS_CONFIG_FIELDS = new Set(['accessKeyId', 'access_key_id', 'secretAccessKey', 'secret_access_key', 'sessionToken', 'session_token'])
const DOPPLER_CONFIG_FIELDS = new Set(['serviceToken', 'service_token'])

const handlers = createHandlers({
  async GET(_req, ctx, params) {
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.external_secret_stores, id, ctx.orgId)
    if (!resource) return notFound('External secret store not found')
    const { data, error } = await supabaseAdmin
      .from(TABLES.external_secret_stores)
      .select('id, org_id, name, provider, endpoint_url, aws_region, status, last_tested_at, last_error, created_by, created_at, updated_at')
      .eq('id', id)
      .eq('org_id', ctx.orgId)
      .maybeSingle()
    if (error || !data) return notFound('External secret store not found')
    const response = ok(data)
    response.headers.set('Cache-Control', 'no-store, private')
    return response
  },

  async PATCH(req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const id = params.id
    const log = requestLogger(req, ctx)
    const resource = await verifyOrgAccess(TABLES.external_secret_stores, id, ctx.orgId)
    if (!resource) return notFound('External secret store not found')

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, MAX_BODY_BYTES) } catch { return badRequest('Invalid or oversized JSON body') }

    const updates: Record<string, unknown> = {}
    if (typeof body.name === 'string') {
      const name = body.name.trim()
      if (!name || name.length > MAX_NAME_LENGTH) return badRequest('name must be 1-200 characters')
      updates.name = name
    }
    if (typeof body.endpointUrl === 'string') {
      const endpointUrl = body.endpointUrl.trim()
      if (endpointUrl.length > MAX_ENDPOINT_LENGTH) return badRequest('endpointUrl must be at most 500 characters')
      if (endpointUrl && !endpointUrl.startsWith('https://')) return badRequest('endpointUrl must use the https scheme')
      updates.endpoint_url = endpointUrl
    }
    if (typeof body.awsRegion === 'string') {
      const awsRegion = body.awsRegion.trim()
      if (awsRegion.length > MAX_AWS_REGION_LENGTH) return badRequest('awsRegion must be at most 80 characters')
      updates.aws_region = awsRegion
    }
    if (typeof body.status === 'string') {
      if (!['active', 'disabled'].includes(body.status)) return badRequest('status must be one of: active, disabled')
      updates.status = body.status
    }
    // The config is always replaced as a whole (no per-field PATCH) so
    // a credential rotation that updates the Vault token does not have
    // to know which fields the previous config had.
    if (body.config !== undefined) {
      const config = body.config
      if (!config || typeof config !== 'object' || Array.isArray(config)) {
        return badRequest('config must be an object')
      }
      const configBytes = Buffer.byteLength(JSON.stringify(config), 'utf8')
      if (configBytes > MAX_CONFIG_BYTES) return badRequest('config exceeds the 16 KB limit')
      const provider = String(resource.provider)
      if (!isExternalSecretProvider(provider)) return badRequest(`Store has unsupported provider '${provider}'`)
      const configRecord = config as Record<string, unknown>
      const allowedFields = provider === 'hashicorp_vault' ? VAULT_CONFIG_FIELDS
        : provider === 'aws_secrets_manager' ? AWS_CONFIG_FIELDS
        : DOPPLER_CONFIG_FIELDS
      for (const key of Object.keys(configRecord)) {
        if (!allowedFields.has(key)) return badRequest(`config field '${key}' is not supported by provider '${provider}'`)
      }
      // Re-run the required-field checks so a config update cannot
      // accidentally wipe a required field.
      if (provider === 'hashicorp_vault') {
        if (typeof configRecord.token !== 'string' || !configRecord.token.trim()) {
          return badRequest('Vault store requires a non-empty string config.token')
        }
      } else if (provider === 'aws_secrets_manager') {
        if (typeof configRecord.accessKeyId !== 'string' && typeof configRecord.access_key_id !== 'string') {
          return badRequest('AWS store requires config.accessKeyId')
        }
        if (typeof configRecord.secretAccessKey !== 'string' && typeof configRecord.secret_access_key !== 'string') {
          return badRequest('AWS store requires config.secretAccessKey')
        }
      } else if (provider === 'doppler') {
        if (typeof configRecord.serviceToken !== 'string' || !/^dp\.[A-Za-z0-9._-]{20,400}$/.test(configRecord.serviceToken)) {
          return badRequest('Doppler store requires a non-empty config.serviceToken matching the Doppler service token format')
        }
      }
      updates.encrypted_config = encryptCredential(configRecord)
    }

    if (Object.keys(updates).length === 0) return badRequest('No updatable fields supplied')
    const { data, error } = await safeSingle(
      supabaseAdmin
        .from(TABLES.external_secret_stores)
        .update(updates)
        .eq('id', id)
        .eq('org_id', ctx.orgId)
        .select('id, org_id, name, provider, endpoint_url, aws_region, status, last_tested_at, last_error, created_by, created_at, updated_at'),
    )
    if (error || !data) {
      log.error({ error, id }, 'Failed to update external secret store')
      const errorCode = (error as { code?: string } | null)?.code
      if (errorCode === '23505') return badRequest('An external secret store with this name already exists in your organization')
      return serverError('Failed to update external secret store')
    }
    // The TTL credential cache may still hold secrets resolved from
    // the previous store config; clear it so the next resolve uses the
    // new values.
    credentialCache.clear()
    log.info({ id, updates: Object.keys(updates) }, 'External secret store updated')
    return ok(data)
  },

  async DELETE(_req, ctx, params) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const id = params.id
    const resource = await verifyOrgAccess(TABLES.external_secret_stores, id, ctx.orgId)
    if (!resource) return notFound('External secret store not found')

    // A store that is still referenced by a credential cannot be
    // deleted — the foreign key on delete set null would orphan the
    // credential's external reference, but the engine would then
    // fail closed on every run of that credential. Reject explicitly
    // so the user knows which credentials to update first.
    const { count: linkedCount, error: linkedError } = await supabaseAdmin
      .from(TABLES.credentials)
      .select('id', { count: 'exact', head: true })
      .eq('external_store_id', id)
    if (linkedError) return serverError('Could not verify whether any credentials reference this store')
    if ((linkedCount ?? 0) > 0) {
      return badRequest(`${linkedCount} credential(s) still reference this external secret store. Re-bind them before deleting the store.`)
    }

    const { error } = await supabaseAdmin.from(TABLES.external_secret_stores)
      .delete()
      .eq('id', id)
      .eq('org_id', ctx.orgId)
    if (error) return serverError('Failed to delete external secret store')
    credentialCache.clear()
    return ok({ deleted: true })
  },
})

export const { GET, PATCH, DELETE } = handlers
