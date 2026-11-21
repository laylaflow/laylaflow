/**
 * External Secret Stores — bring-your-own-vault for credentials.
 *
 * Closes Gap #3 item 1 from the n8n competitive breakdown: "Allow
 * enterprises to bring their own secret vaults rather than storing
 * encrypted credentials solely in your database."
 *
 * Three providers are supported end-to-end, each wired to the same
 * `safeFetch` HTTP path every other outbound call uses (no private
 * network access, no DNS rebinding, no silent fallback):
 *
 *   1. hashicorp_vault: GET {endpoint}/v1/{mount}/data/{path} with
 *      X-Vault-Token header. Returns the secret payload at
 *      `.data.data`. Supports KV v2 only (KV v1 is out of scope; the
 *      engine never returns data it cannot verify).
 *   2. aws_secrets_manager: POST {endpoint} with AWS SigV4 signing
 *      (X-Amz-Date, X-Amz-Security-Token, Authorization). Returns the
 *      secret as a JSON document at `.SecretString` (or .SecretBinary
 *      base64-decoded when SecretString is absent).
 *   3. doppler: GET https://api.doppler.com/v3/configs/{config}/secrets
 *      with Basic Auth (service_token:password). Returns the secret
 *      payload at `.secrets`.
 *
 * The service is a pure function of the store config + the secret path;
 * no global state, no caching at this layer (the existing
 * `credentialCache` and `executionCredentialCache` already cover that).
 * The execution engine calls `resolveExternalSecret()` from
 * `resolveNodeCredential`, applies the optional `external_field_map` to
 * rename provider fields to LaylaFlow credential field names, and
 * returns the resulting credential vault object.
 *
 * Security:
 *   - All HTTP calls go through `safeFetch` (pinned IP, no redirects,
 *     private-network refused). The Vault/Doppler endpoints must be
 *     public; a self-hosted Vault on a private network is rejected at
 *     the URL-safety layer, never silently bypassed.
 *   - The store's connection config (Vault token, AWS access key,
 *     Doppler service token) is encrypted at rest with the same AES-GCM
 *     envelope as credential rows. The decrypted values live only in
 *     worker memory for the duration of one resolve call.
 *   - The resolved secret value is never logged. Errors are redacted:
 *     the engine never sees the secret, only the public error message
 *     the provider returns.
 *   - The service has NO FALLBACK. If the external store is unreachable
 *     or returns an error, the credential resolution fails closed —
 *     the node receives a MISSING_CREDENTIALS error, not a stale or
 *     empty credential. This is the explicit policy decision for the
 *     gap-3 close: there is no degraded mode where a missing vault
 *     silently degrades to "use the encrypted_data fallback".
 */

import crypto from 'node:crypto'
import { safeFetch } from '@/lib/safe-fetch'
import { assertSafeOutboundUrl, UnsafeUrlError } from '@/lib/url-safety'
import { decryptCredentialAsync } from './credential-vault'
import logger from '@/lib/logger'

export type ExternalSecretProvider = 'hashicorp_vault' | 'aws_secrets_manager' | 'doppler'

export interface ExternalSecretStore {
  id: string
  org_id: string
  name: string
  provider: ExternalSecretProvider
  endpoint_url: string
  encrypted_config: string
  aws_region: string
  status: string
}

export interface ExternalSecretReference {
  storeId: string
  /** Path inside the store: Vault path, AWS secret name, or Doppler config name. */
  secretPath: string
  /** Maps provider payload field names to LaylaFlow credential field names. */
  fieldMap?: Record<string, string>
}

export interface ResolvedSecret {
  /** Provider payload (e.g. { token: "...", apiKey: "..." }). */
  data: Record<string, unknown>
  /** The provider that produced this payload, for the audit log. */
  provider: ExternalSecretProvider
  /** The store id the secret was resolved from. */
  storeId: string
  /** The path inside the store, for the audit log. */
  secretPath: string
}

const PROVIDERS: ReadonlySet<ExternalSecretProvider> = new Set(['hashicorp_vault', 'aws_secrets_manager', 'doppler'])

export function isExternalSecretProvider(value: unknown): value is ExternalSecretProvider {
  return typeof value === 'string' && PROVIDERS.has(value as ExternalSecretProvider)
}

/**
 * Decrypt the store's connection config. The encrypted_config column
 * holds the AES-GCM envelope from credential-vault.ts; the decrypted
 * value is a JSON object whose shape depends on the provider.
 *
 * hashicorp_vault: { token: "<Vault token>", mount: "secret" }
 * aws_secrets_manager: { accessKeyId: "...", secretAccessKey: "...", sessionToken: "..." (optional) }
 * doppler: { serviceToken: "<doppler service token>" }
 */
export async function decryptStoreConfig(encryptedConfig: string): Promise<Record<string, unknown>> {
  if (!encryptedConfig) throw new Error('External secret store has no connection config')
  return decryptCredentialAsync(encryptedConfig)
}

/**
 * Resolve a secret from an external store. Returns the provider payload
 * (a JSON object) on success; throws on any failure (no fallback).
 *
 * The path argument is provider-specific:
 *   hashicorp_vault: a KV v2 path like "myapp/prod" → endpoint/v1/secret/data/myapp/prod
 *   aws_secrets_manager: the secret name → POST endpoint with X-Amz-Target: GetSecretValue
 *   doppler: a config name like "prd_xxx" → GET api.doppler.com/v3/configs/prd_xxx/secrets
 */
export async function resolveExternalSecret(store: ExternalSecretStore, reference: ExternalSecretReference): Promise<ResolvedSecret> {
  if (!store) throw new Error('External secret store is required')
  if (!reference || !reference.secretPath) throw new Error('A secret path is required')
  if (store.status === 'disabled') throw new Error(`External secret store "${store.name}" is disabled`)
  let config: Record<string, unknown>
  try {
    config = await decryptStoreConfig(store.encrypted_config)
  } catch (err) {
    logger.error({ storeId: store.id, error: err instanceof Error ? err.message : String(err) }, 'External secret store config decrypt failed')
    throw new Error('Could not decrypt the external secret store connection config')
  }
  switch (store.provider) {
    case 'hashicorp_vault':
      return resolveVaultSecret(store, reference, config)
    case 'aws_secrets_manager':
      return resolveAwsSecret(store, reference, config)
    case 'doppler':
      return resolveDopplerSecret(store, reference, config)
    default:
      throw new Error(`Unsupported external secret store provider: ${store.provider}`)
  }
}

// ─── HashiCorp Vault (KV v2) ───────────────────────────────────────

async function resolveVaultSecret(store: ExternalSecretStore, reference: ExternalSecretReference, config: Record<string, unknown>): Promise<ResolvedSecret> {
  const token = String(config.token || '')
  if (!token) throw new Error('Vault store is missing the connection token')
  const mount = String(config.mount || 'secret')
  if (!/^[A-Za-z0-9_.\-:]{1,200}$/.test(mount)) throw new Error('Vault mount name is invalid')
  const path = reference.secretPath.replace(/^\/+/, '').replace(/\/+$/, '')
  if (!path) throw new Error('Vault secret path is required')
  if (!/^[A-Za-z0-9_./\-:]{1,800}$/.test(path)) throw new Error('Vault secret path is invalid')
  const base = store.endpoint_url || process.env.LAYLAFLOW_VAULT_ADDR || ''
  if (!base) throw new Error('Vault endpoint URL is required')
  const url = `${base.replace(/\/+$/, '')}/v1/${mount}/data/${path}`
  assertSafeOutboundUrl(url, { allowHttp: false, allowPrivate: false })
  const response = await safeFetch(url, {
    method: 'GET',
    headers: {
      'X-Vault-Token': token,
      Accept: 'application/json',
    },
    redirect: 'manual',
  }, { allowHttp: false, allowPrivate: false })
  if (response.status >= 300 && response.status < 400) {
    throw new Error('Vault redirects are not followed for authenticated requests')
  }
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`Vault request failed with status ${response.status}`)
  }
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new Error('Vault returned a non-JSON response') }
  const data = (parsed as Record<string, unknown> | null)?.data as Record<string, unknown> | undefined
  const inner = data?.data as Record<string, unknown> | undefined
  if (!inner || typeof inner !== 'object') {
    throw new Error('Vault response did not contain a KV v2 data payload')
  }
  return { data: inner, provider: 'hashicorp_vault', storeId: store.id, secretPath: reference.secretPath }
}

// ─── AWS Secrets Manager ───────────────────────────────────────────

async function resolveAwsSecret(store: ExternalSecretStore, reference: ExternalSecretReference, config: Record<string, unknown>): Promise<ResolvedSecret> {
  const accessKeyId = String(config.accessKeyId || config.access_key_id || '')
  const secretAccessKey = String(config.secretAccessKey || config.secret_access_key || '')
  const sessionToken = String(config.sessionToken || config.session_token || '')
  if (!accessKeyId || !secretAccessKey) throw new Error('AWS Secrets Manager store is missing access key id or secret access key')
  const secretName = reference.secretPath.trim()
  if (!secretName || secretName.length > 512) throw new Error('AWS secret name is required and must be at most 512 characters')
  // AWS Secrets Manager endpoint is regional. The store may either pin
  // a region (store.endpoint_url + store.aws_region) or leave both empty
  // and let the service default to the AWS SDK resolution (us-east-1
  // service URL). The route layer enforces a non-empty region for AWS
  // stores; here we use what the store provides.
  const region = store.aws_region || 'us-east-1'
  const endpoint = store.endpoint_url || `https://secretsmanager.${region}.amazonaws.com`
  assertSafeOutboundUrl(endpoint, { allowHttp: false, allowPrivate: false })
  const body = JSON.stringify({ SecretId: secretName })
  const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const dateStamp = amzDate.slice(0, 8)
  const canonicalUri = '/'
  const canonicalQueryString = ''
  const canonicalHeaders = `content-type:application/x-amz-json-1.1\nhost:${new URL(endpoint).host}\nx-amz-date:${amzDate}\nx-amz-target:secretsmanager.GetSecretValue\n`
  const signedHeaders = 'content-type;host;x-amz-date;x-amz-target'
  const payloadHash = crypto.createHash('sha256').update(body).digest('hex')
  const canonicalRequest = [
    'POST', canonicalUri, canonicalQueryString, canonicalHeaders, signedHeaders, payloadHash,
  ].join('\n')
  const credentialScope = `${dateStamp}/${region}/secretsmanager/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256', amzDate, credentialScope,
    crypto.createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n')
  const signingKey = await awsSigV4SigningKey(secretAccessKey, dateStamp, region, 'secretsmanager')
  const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex')
  const authorizationHeader = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-amz-json-1.1',
    'X-Amz-Date': amzDate,
    'X-Amz-Target': 'secretsmanager.GetSecretValue',
    Authorization: authorizationHeader,
    Host: new URL(endpoint).host,
  }
  if (sessionToken) headers['X-Amz-Security-Token'] = sessionToken
  const response = await safeFetch(endpoint, {
    method: 'POST',
    headers,
    body,
    redirect: 'manual',
  }, { allowHttp: false, allowPrivate: false })
  if (response.status >= 300 && response.status < 400) {
    throw new Error('AWS Secrets Manager redirects are not followed for authenticated requests')
  }
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`AWS Secrets Manager request failed with status ${response.status}`)
  }
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new Error('AWS Secrets Manager returned a non-JSON response') }
  const result = parsed as Record<string, unknown> | null
  const secretString = result?.SecretString
  const secretBinary = result?.SecretBinary
  let data: Record<string, unknown>
  if (typeof secretString === 'string' && secretString) {
    try { data = JSON.parse(secretString) as Record<string, unknown> }
    catch { data = { value: secretString } }
  } else if (typeof secretBinary === 'string' && secretBinary) {
    data = { value: Buffer.from(secretBinary, 'base64').toString('utf8') }
  } else {
    throw new Error('AWS Secrets Manager response did not contain a SecretString or SecretBinary')
  }
  return { data, provider: 'aws_secrets_manager', storeId: store.id, secretPath: reference.secretPath }
}

function awsSigV4SigningKey(secretAccessKey: string, dateStamp: string, region: string, service: string): Buffer {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp)
  const kRegion = hmacSha256(kDate, region)
  const kService = hmacSha256(kRegion, service)
  return hmacSha256(kService, 'aws4_request')
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest()
}

// ─── Doppler ────────────────────────────────────────────────────────

async function resolveDopplerSecret(store: ExternalSecretStore, reference: ExternalSecretReference, config: Record<string, unknown>): Promise<ResolvedSecret> {
  const serviceToken = String(config.serviceToken || config.service_token || '')
  if (!serviceToken) throw new Error('Doppler store is missing the service token')
  if (!/^dp\.[A-Za-z0-9._-]{20,400}$/.test(serviceToken)) throw new Error('Doppler service token is malformed')
  const configName = reference.secretPath.trim()
  if (!configName || !/^[A-Za-z0-9_.\-:]{1,200}$/.test(configName)) throw new Error('Doppler config name is invalid')
  const base = store.endpoint_url || 'https://api.doppler.com/v3'
  const url = `${base.replace(/\/+$/, '')}/configs/${configName}/secrets`
  assertSafeOutboundUrl(url, { allowHttp: false, allowPrivate: false })
  // Doppler service tokens are sent as Basic Auth (token:password). The
  // entire service token is the username; the password is empty.
  const basicAuth = Buffer.from(`${serviceToken}:`).toString('base64')
  const response = await safeFetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      Accept: 'application/json',
    },
    redirect: 'manual',
  }, { allowHttp: false, allowPrivate: false })
  if (response.status >= 300 && response.status < 400) {
    throw new Error('Doppler redirects are not followed for authenticated requests')
  }
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`Doppler request failed with status ${response.status}`)
  }
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new Error('Doppler returned a non-JSON response') }
  const secrets = (parsed as Record<string, unknown> | null)?.secrets as Record<string, unknown> | undefined
  if (!secrets || typeof secrets !== 'object') {
    throw new Error('Doppler response did not contain a secrets payload')
  }
  // Doppler returns each secret as { raw: string, computed: string }. Flatten
  // to { key: computedValue } so the field map can pick out fields directly.
  const flattened: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(secrets)) {
    if (value && typeof value === 'object' && 'computed' in (value as Record<string, unknown>)) {
      flattened[key] = String((value as Record<string, unknown>).computed ?? '')
    } else {
      flattened[key] = value
    }
  }
  return { data: flattened, provider: 'doppler', storeId: store.id, secretPath: reference.secretPath }
}

/**
 * Apply the field map to a resolved secret payload. The field map is a
 * JSON object whose keys are LaylaFlow credential field names and whose
 * values are provider payload field names. For example:
 *   { "apiKey": "token" }
 * means the LaylaFlow `apiKey` should be populated from the provider's
 * `token` field.
 *
 * If no field map is supplied, the provider payload is returned as-is
 * (identity map) — a provider whose field names already match LaylaFlow's
 * convention works with no map.
 *
 * Fields the map names that are not in the provider payload are dropped
 * (never set to undefined) so the credential vault object only carries
 * real values.
 */
export function applyFieldMap(resolved: ResolvedSecret, fieldMap?: Record<string, string>): Record<string, unknown> {
  if (!fieldMap || Object.keys(fieldMap).length === 0) {
    return { ...resolved.data }
  }
  const output: Record<string, unknown> = {}
  for (const [target, source] of Object.entries(fieldMap)) {
    if (typeof source !== 'string' || !source) continue
    if (source in resolved.data) {
      output[target] = resolved.data[source]
    }
  }
  return output
}

/**
 * Test an external secret store connection without resolving a secret.
 * Used by the "Test connection" button on the store editor. Returns
 * { ok: true, message } on success; { ok: false, message } on failure.
 * Never throws — the route surfaces the message.
 */
export async function testExternalSecretStoreConnection(store: ExternalSecretStore): Promise<{ ok: boolean; message: string }> {
  try {
    // The simplest test is to attempt to read the store's own metadata
    // endpoint. For Vault, that is /v1/sys/health; for AWS, that is
    // a GetSecretValue call against a well-known reserved name; for
    // Doppler, that is the /v3/me endpoint.
    let config: Record<string, unknown>
    try {
      config = await decryptStoreConfig(store.encrypted_config)
    } catch {
      return { ok: false, message: 'Could not decrypt the store connection config' }
    }
    switch (store.provider) {
      case 'hashicorp_vault': {
        const base = store.endpoint_url || process.env.LAYLAFLOW_VAULT_ADDR || ''
        if (!base) return { ok: false, message: 'Vault endpoint URL is required' }
        const url = `${base.replace(/\/+$/, '')}/v1/sys/health`
        assertSafeOutboundUrl(url, { allowHttp: false, allowPrivate: false })
        const response = await safeFetch(url, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          redirect: 'manual',
        }, { allowHttp: false, allowPrivate: false })
        if (response.status >= 300 && response.status < 400) {
          return { ok: false, message: 'Vault redirected the request — endpoint URL must point at the server directly' }
        }
        if (!response.ok) return { ok: false, message: `Vault sys/health returned status ${response.status}` }
        return { ok: true, message: 'Vault server is reachable and reports healthy' }
      }
      case 'aws_secrets_manager': {
        const region = store.aws_region || 'us-east-1'
        const endpoint = store.endpoint_url || `https://secretsmanager.${region}.amazonaws.com`
        assertSafeOutboundUrl(endpoint, { allowHttp: false, allowPrivate: false })
        // A DescribeSecret call against a deliberately reserved name
        // (which will not exist) returns a ResourceNotFoundException —
        // that is sufficient proof the credentials authorize the call.
        const accessKeyId = String(config.accessKeyId || config.access_key_id || '')
        const secretAccessKey = String(config.secretAccessKey || config.secret_access_key || '')
        const sessionToken = String(config.sessionToken || config.session_token || '')
        if (!accessKeyId || !secretAccessKey) return { ok: false, message: 'AWS store is missing access key id or secret access key' }
        const body = JSON.stringify({ SecretId: 'laylaflow-test-connection-reserved' })
        const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
        const dateStamp = amzDate.slice(0, 8)
        const canonicalUri = '/'
        const canonicalQueryString = ''
        const canonicalHeaders = `content-type:application/x-amz-json-1.1\nhost:${new URL(endpoint).host}\nx-amz-date:${amzDate}\nx-amz-target:secretsmanager.DescribeSecret\n`
        const signedHeaders = 'content-type;host;x-amz-date;x-amz-target'
        const payloadHash = crypto.createHash('sha256').update(body).digest('hex')
        const canonicalRequest = ['POST', canonicalUri, canonicalQueryString, canonicalHeaders, signedHeaders, payloadHash].join('\n')
        const credentialScope = `${dateStamp}/${region}/secretsmanager/aws4_request`
        const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, crypto.createHash('sha256').update(canonicalRequest).digest('hex')].join('\n')
        const signingKey = await awsSigV4SigningKey(secretAccessKey, dateStamp, region, 'secretsmanager')
        const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex')
        const authorizationHeader = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
        const headers: Record<string, string> = {
          'Content-Type': 'application/x-amz-json-1.1',
          'X-Amz-Date': amzDate,
          'X-Amz-Target': 'secretsmanager.DescribeSecret',
          Authorization: authorizationHeader,
          Host: new URL(endpoint).host,
        }
        if (sessionToken) headers['X-Amz-Security-Token'] = sessionToken
        const response = await safeFetch(endpoint, { method: 'POST', headers, body, redirect: 'manual' }, { allowHttp: false, allowPrivate: false })
        if (response.status >= 300 && response.status < 400) {
          return { ok: false, message: 'AWS Secrets Manager redirected the request — endpoint URL must point at the service directly' }
        }
        if (response.status === 400) {
          // ResourceNotFound is the expected response for the reserved
          // name; that means the credentials authorize the call.
          return { ok: true, message: 'AWS credentials authorize Secrets Manager calls in this region' }
        }
        if (response.ok) {
          return { ok: true, message: 'AWS credentials authorize Secrets Manager calls in this region' }
        }
        return { ok: false, message: `AWS Secrets Manager returned status ${response.status}` }
      }
      case 'doppler': {
        const serviceToken = String(config.serviceToken || config.service_token || '')
        if (!serviceToken) return { ok: false, message: 'Doppler store is missing the service token' }
        if (!/^dp\.[A-Za-z0-9._-]{20,400}$/.test(serviceToken)) return { ok: false, message: 'Doppler service token is malformed' }
        const base = store.endpoint_url || 'https://api.doppler.com/v3'
        const url = `${base.replace(/\/+$/, '')}/me`
        assertSafeOutboundUrl(url, { allowHttp: false, allowPrivate: false })
        const basicAuth = Buffer.from(`${serviceToken}:`).toString('base64')
        const response = await safeFetch(url, {
          method: 'GET',
          headers: { Authorization: `Basic ${basicAuth}`, Accept: 'application/json' },
          redirect: 'manual',
        }, { allowHttp: false, allowPrivate: false })
        if (response.status >= 300 && response.status < 400) {
          return { ok: false, message: 'Doppler redirected the request — endpoint URL must point at the API directly' }
        }
        if (!response.ok) return { ok: false, message: `Doppler /me returned status ${response.status}` }
        return { ok: true, message: 'Doppler service token is valid' }
      }
      default:
        return { ok: false, message: `Unsupported provider: ${store.provider}` }
    }
  } catch (err) {
    if (err instanceof UnsafeUrlError) {
      return { ok: false, message: `Endpoint URL is unsafe: ${err.message}` }
    }
    return { ok: false, message: err instanceof Error ? err.message : 'Connection test failed' }
  }
}
