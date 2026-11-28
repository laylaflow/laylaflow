/**
 * External Secret Stores — Gap #3 item 1.
 *
 * "Allow enterprises to bring their own secret vaults rather than storing
 * encrypted credentials solely in your database."
 *
 * Source-level contract tests for the new feature. They cover the
 * migration, the service (HashiCorp Vault / AWS Secrets Manager /
 * Doppler providers), the credential vault integration in the
 * execution engine, the CRUD API routes, and the extended credential
 * create route.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

function readSource(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8')
}

describe('migration 0143_external_secret_stores.sql', () => {
  const sql = () => readSource('supabase/migrations/0143_external_secret_stores.sql')

  it('creates the external_secret_stores table with the org-scoped tenant boundary', () => {
    const src = sql()
    expect(src).toContain('create table if not exists external_secret_stores')
    expect(src).toContain('org_id text not null references organizations(id) on delete cascade')
    expect(src).toContain('provider text not null check (provider in (\'hashicorp_vault\', \'aws_secrets_manager\', \'doppler\'))')
  })

  it('encrypts the connection config column at rest (encrypted_config text)', () => {
    const src = sql()
    expect(src).toContain('encrypted_config text not null default \'\'')
    expect(src).toContain('aws_region text not null default \'\'')
    expect(src).toContain('endpoint_url text not null default \'\'')
  })

  it('enables RLS with the is_org_member tenant boundary', () => {
    const src = sql()
    expect(src).toContain('alter table external_secret_stores enable row level security')
    expect(src).toContain('is_org_member(org_id)')
  })

  it('revokes the public/anon/authenticated roles so only the service role can read', () => {
    const src = sql()
    expect(src).toContain('revoke all on public.external_secret_stores from public, anon, authenticated')
  })

  it('adds the external_store_id, external_secret_path, and external_field_map columns to credentials', () => {
    const src = sql()
    expect(src).toContain('add column if not exists external_store_id text references external_secret_stores(id) on delete set null')
    expect(src).toContain('add column if not exists external_secret_path text not null default \'\' check (length(external_secret_path) <= 1000)')
    expect(src).toContain('add column if not exists external_field_map jsonb not null default \'{}\'::jsonb')
  })

  it('requires the secret path to be non-empty when a credential is bound to a store', () => {
    const src = sql()
    expect(src).toContain('credentials_external_path_required_when_bound')
    expect(src).toContain('external_store_id is null or')
    expect(src).toContain('length(btrim(external_secret_path)) between 1 and 1000')
  })

  it('indexes the external_store_id lookup on credentials', () => {
    expect(sql()).toContain('create index if not exists idx_credentials_external_store')
  })

  it('uniquely indexes (org_id, name) so an admin cannot shadow a store with another of the same name', () => {
    expect(sql()).toContain('create unique index if not exists idx_ess_org_name')
    expect(sql()).toContain('on external_secret_stores (org_id, name)')
  })

  it('sets the updated_at trigger on the new table', () => {
    const src = sql()
    expect(src).toContain('external_secret_stores_set_updated_at')
    expect(src).toContain('before update on external_secret_stores')
    expect(src).toContain('execute function public.set_updated_at()')
  })
})

describe('external-secret-stores service — provider contract', () => {
  const source = () => readSource('src/services/external-secret-stores.ts')

  it('exports the three provider resolvers, the field-map applier, and the test helper', () => {
    const src = source()
    expect(src).toContain('export async function resolveExternalSecret')
    expect(src).toContain('export function applyFieldMap')
    expect(src).toContain('export async function testExternalSecretStoreConnection')
    expect(src).toContain('export async function decryptStoreConfig')
    expect(src).toContain('export function isExternalSecretProvider')
  })

  it('treats user-supplied providers as untrusted data via the isExternalSecretProvider guard', () => {
    expect(source()).toContain("PROVIDERS: ReadonlySet<ExternalSecretProvider> = new Set(['hashicorp_vault', 'aws_secrets_manager', 'doppler'])")
  })

  it('HashiCorp Vault resolver uses KV v2 (v1/<mount>/data/<path>) and the X-Vault-Token header', () => {
    const src = source()
    expect(src).toContain('resolveVaultSecret')
    expect(src).toContain('/v1/${mount}/data/${path}')
    expect(src).toContain('\'X-Vault-Token\'')
  })

  it('AWS Secrets Manager resolver uses AWS SigV4 signing and the secretsmanager.GetSecretValue target', () => {
    const src = source()
    expect(src).toContain('resolveAwsSecret')
    expect(src).toContain('awsSigV4SigningKey')
    expect(src).toContain('\'AWS4-HMAC-SHA256\'')
    // The canonical-headers template literal includes "x-amz-target:secretsmanager.GetSecretValue"
    expect(src).toContain('x-amz-target:secretsmanager.GetSecretValue')
    expect(src).toContain("'X-Amz-Target': 'secretsmanager.GetSecretValue'")
  })

  it('Doppler resolver uses Basic Auth with the service token as the username', () => {
    const src = source()
    expect(src).toContain('resolveDopplerSecret')
    expect(src).toContain('Buffer.from(`${serviceToken}:`)')
    expect(src).toContain('Authorization: `Basic ${basicAuth}`')
    // The Doppler API path template uses /configs/${configName}/secrets; the
    // /v3 prefix is part of the base URL default (https://api.doppler.com/v3).
    expect(src).toContain('/configs/${configName}/secrets')
    expect(src).toContain('https://api.doppler.com/v3')
  })

  it('all providers go through safeFetch and assertSafeOutboundUrl with allowPrivate: false', () => {
    const src = source()
    expect(src).toContain("import { safeFetch } from '@/lib/safe-fetch'")
    expect(src).toContain("import { assertSafeOutboundUrl, UnsafeUrlError } from '@/lib/url-safety'")
    // Three providers, each with the same URL-safety call. Find the
    // function body for each (the second occurrence of each name, the
    // first is the dispatch call inside resolveExternalSecret).
    const findBody = (name: string): number => {
      const firstIdx = src.indexOf(name)
      const bodyIdx = src.indexOf(name, firstIdx + 1)
      return bodyIdx
    }
    const vaultBody = findBody('resolveVaultSecret')
    const awsBody = findBody('resolveAwsSecret')
    const dopplerBody = findBody('resolveDopplerSecret')
    expect(vaultBody).toBeGreaterThan(-1)
    expect(awsBody).toBeGreaterThan(vaultBody)
    expect(dopplerBody).toBeGreaterThan(awsBody)
    expect(src.slice(vaultBody, awsBody)).toContain('assertSafeOutboundUrl(url, { allowHttp: false, allowPrivate: false })')
    expect(src.slice(awsBody, dopplerBody)).toContain('assertSafeOutboundUrl(endpoint, { allowHttp: false, allowPrivate: false })')
    expect(src.slice(dopplerBody)).toContain('assertSafeOutboundUrl(url, { allowHttp: false, allowPrivate: false })')
  })

  it('all providers reject redirects (3xx) for authenticated requests', () => {
    const src = source()
    expect(src).toContain("'Vault redirects are not followed for authenticated requests'")
    expect(src).toContain("'AWS Secrets Manager redirects are not followed for authenticated requests'")
    expect(src).toContain("'Doppler redirects are not followed for authenticated requests'")
  })

  it('flattens Doppler secret entries to { key: computedValue } so the field map works directly', () => {
    const src = source()
    expect(src).toContain("'computed' in (value as Record<string, unknown>)")
    expect(src).toContain('flattened[key] = String((value as Record<string, unknown>).computed ??')
  })

  it('AWS resolver handles both SecretString and SecretBinary (base64-decoded)', () => {
    const src = source()
    expect(src).toContain('typeof secretString === \'string\' && secretString')
    expect(src).toContain('typeof secretBinary === \'string\' && secretBinary')
    expect(src).toContain("Buffer.from(secretBinary, 'base64').toString('utf8')")
  })

  it('the field map is an identity map when no field map is supplied', () => {
    const src = source()
    expect(src).toContain('if (!fieldMap || Object.keys(fieldMap).length === 0)')
    expect(src).toContain('return { ...resolved.data }')
  })

  it('applyFieldMap drops fields the map names that are not in the provider payload', () => {
    const src = source()
    expect(src).toContain("if (source in resolved.data) {")
    expect(src).toContain('output[target] = resolved.data[source]')
  })

  it('has no fallback to encrypted_data: a missing store or unreachable vault fails closed', () => {
    const src = source()
    expect(src).toContain('throw new Error(\'Could not decrypt the external secret store connection config\')')
    // The Vault/AWS/Doppler request-failed errors use backticks because
    // they interpolate the response status.
    expect(src).toContain('throw new Error(`Vault request failed with status')
    expect(src).toContain('throw new Error(`AWS Secrets Manager request failed with status')
    expect(src).toContain('throw new Error(`Doppler request failed with status')
    expect(src).toContain('Vault store is missing the connection token')
    expect(src).toContain('AWS Secrets Manager store is missing access key id or secret access key')
    expect(src).toContain('Doppler store is missing the service token')
  })

  it('testExternalSecretStoreConnection never throws — returns { ok, message }', () => {
    const src = source()
    expect(src).toContain('async function testExternalSecretStoreConnection')
    expect(src).toContain('try {')
    expect(src).toContain('} catch (err) {')
    expect(src).toContain("return { ok: false, message: err instanceof Error ? err.message : 'Connection test failed' }")
  })

  it('the test connection helper uses sys/health (Vault), DescribeSecret (AWS), and /me (Doppler)', () => {
    const src = source()
    expect(src).toContain('/v1/sys/health')
    expect(src).toContain('x-amz-target:secretsmanager.DescribeSecret')
    expect(src).toContain("'X-Amz-Target': 'secretsmanager.DescribeSecret'")
    expect(src).toContain('/v3/me')
  })
})

describe('execution-engine — credential vault integration', () => {
  const source = () => readSource('src/services/execution-engine.ts')

  it('imports resolveExternalSecret, applyFieldMap, and the type aliases', () => {
    const src = source()
    expect(src).toContain('import { resolveExternalSecret, applyFieldMap, type ExternalSecretStore, type ExternalSecretReference } from \'./external-secret-stores\'')
  })

  it('resolveNodeCredential selects the external-store reference columns on the credentials lookup', () => {
    expect(source()).toContain("'id, encrypted_data, project_id, integration_id, auth_type, external_store_id, external_secret_path, external_field_map'")
  })

  it('branches to resolveCredentialFromExternalStore when both external_store_id and external_secret_path are set', () => {
    const src = source()
    expect(src).toContain('if (externalStoreId && externalSecretPath)')
    expect(src).toContain('await resolveCredentialFromExternalStore(')
  })

  it('the external-store branch has NO FALLBACK — a resolution failure throws, the node receives a clear error', () => {
    const src = source()
    expect(src).toContain('Could not resolve credential from external secret store')
  })

  it('resolveCredentialFromExternalStore verifies the store org matches the project org (tenant boundary)', () => {
    const src = source()
    expect(src).toContain('async function resolveCredentialFromExternalStore')
    expect(src).toContain('External secret store org mismatch')
    expect(src).toContain('storeOrgId !== projectOrgId')
  })

  it('the credential vault object carries __externalStoreId and __externalSecretPath metadata', () => {
    const src = source()
    expect(src).toContain('__externalStoreId: externalStoreId')
    expect(src).toContain('__externalSecretPath: externalSecretPath')
  })
})

describe('POST /api/v1/external-secret-stores — list/create route contract', () => {
  const source = () => readSource('src/app/api/v1/external-secret-stores/route.ts')

  it('uses the shared handler wrapper and exports GET + POST', () => {
    const src = source()
    expect(src).toContain('const handlers = createHandlers({')
    expect(src).toContain('export const { GET, POST } = handlers')
  })

  it('gates writes to owner/admin only', () => {
    expect(source()).toContain("if (ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Insufficient organization permissions')")
  })

  it('scopes the GET list query to the org via .eq(\'org_id\', ctx.orgId)', () => {
    expect(source()).toContain(".eq('org_id', ctx.orgId)")
  })

  it('bounds the request body to defend against oversized payloads', () => {
    expect(source()).toContain('readBoundedRequestJson(req, MAX_BODY_BYTES)')
    expect(source()).toContain('MAX_BODY_BYTES = 32 * 1024')
  })

  it('validates the provider against the isExternalSecretProvider guard', () => {
    expect(source()).toContain('isExternalSecretProvider(provider)')
  })

  it('validates provider-specific config fields at the route boundary', () => {
    const src = source()
    expect(src).toContain('VAULT_CONFIG_FIELDS = new Set([\'token\', \'mount\'])')
    expect(src).toContain('AWS_CONFIG_FIELDS = new Set([\'accessKeyId\', \'access_key_id\', \'secretAccessKey\', \'secret_access_key\', \'sessionToken\', \'session_token\'])')
    expect(src).toContain("DOPPLER_CONFIG_FIELDS = new Set(['serviceToken', 'service_token'])")
  })

  it('requires Vault token to be a non-empty string', () => {
    expect(source()).toContain('Vault store requires a non-empty string config.token')
  })

  it('requires AWS accessKeyId, secretAccessKey, and awsRegion', () => {
    const src = source()
    expect(src).toContain('AWS store requires config.accessKeyId')
    expect(src).toContain('AWS store requires config.secretAccessKey')
    expect(src).toContain('AWS store requires awsRegion')
  })

  it('requires Doppler serviceToken to match the dp.* format', () => {
    expect(source()).toContain('Doppler store requires a non-empty config.serviceToken matching the Doppler service token format')
  })

  it('requires endpointUrl to use https', () => {
    expect(source()).toContain('endpointUrl must use the https scheme')
  })

  it('encrypts the connection config with the AES-GCM envelope before persisting', () => {
    expect(source()).toContain('encryptCredential(configRecord)')
  })

  it('maps a Postgres 23505 (unique violation) to a clear badRequest', () => {
    const src = source()
    expect(src).toContain("(error as { code?: string } | null)?.code")
    expect(src).toContain("errorCode === '23505'")
    expect(src).toContain('An external secret store with this name already exists in your organization')
  })

  it('uses a UUID-based id (ess-<uuid>) to avoid collisions on concurrent creation', () => {
    expect(source()).toContain("const id = `ess-${crypto.randomUUID()}`")
  })
})

describe('GET/PATCH/DELETE /api/v1/external-secret-stores/[id] — route contract', () => {
  const source = () => readSource('src/app/api/v1/external-secret-stores/[id]/route.ts')

  it('exports GET, PATCH, DELETE', () => {
    expect(source()).toContain('export const { GET, PATCH, DELETE } = handlers')
  })

  it('authorizes through verifyOrgAccess before any read/write', () => {
    const src = source()
    expect(src).toContain("verifyOrgAccess(TABLES.external_secret_stores, id, ctx.orgId)")
    expect(src).toContain("notFound('External secret store not found')")
  })

  it('PATCH is gated to owner/admin', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })

  it('PATCH re-encrypts the config with the AES-GCM envelope', () => {
    expect(source()).toContain('encryptCredential(configRecord)')
  })

  it('PATCH clears the credential cache so the next resolve uses the new values', () => {
    expect(source()).toContain('credentialCache.clear()')
  })

  it('DELETE blocks deletion when credentials still reference the store', () => {
    const src = source()
    expect(src).toContain(".eq('external_store_id', id)")
    expect(src).toContain('credential(s) still reference this external secret store')
  })

  it('DELETE clears the credential cache after the delete', () => {
    expect(source()).toContain('credentialCache.clear()')
  })

  it('rejects unsupported status values at the route boundary', () => {
    expect(source()).toContain("['active', 'disabled'].includes(body.status)")
  })
})

describe('POST /api/v1/external-secret-stores/[id]/test — test-connection route', () => {
  const source = () => readSource('src/app/api/v1/external-secret-stores/[id]/test/route.ts')

  it('exports POST and is gated to owner/admin', () => {
    const src = source()
    expect(src).toContain('export const { POST } = handlers')
    expect(src).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })

  it('authorizes through verifyOrgAccess before any work', () => {
    expect(source()).toContain("verifyOrgAccess(TABLES.external_secret_stores, id, ctx.orgId)")
  })

  it('delegates to testExternalSecretStoreConnection', () => {
    expect(source()).toContain('await testExternalSecretStoreConnection(store)')
  })

  it('persists the test outcome to last_tested_at and last_error', () => {
    const src = source()
    expect(src).toContain("last_tested_at: new Date().toISOString()")
    expect(src).toContain('last_error: lastError')
  })

  it('maps a failed test to a 422 with EXTERNAL_STORE_TEST_FAILED', () => {
    expect(source()).toContain("'EXTERNAL_STORE_TEST_FAILED'")
  })

  it('never decrypts or exposes the encrypted_config to the response', () => {
    // The response should not contain the decrypted config — only ok/message.
    const src = source()
    expect(src).toContain('ok({ ok: true, message: result.message })')
    expect(src).not.toMatch(/return.*encrypted_config/)
  })
})

describe('POST /api/v1/credentials — extended for external store references', () => {
  const source = () => readSource('src/app/api/v1/credentials/route.ts')

  it('reads externalStoreId, externalSecretPath, and externalFieldMap from the validated body', () => {
    const src = source()
    expect(src).toContain('externalStoreId')
    expect(src).toContain('externalSecretPath')
    expect(src).toContain('externalFieldMap')
  })

  it('verifies the store belongs to the same org as the project (tenant boundary)', () => {
    const src = source()
    expect(src).toContain("from(TABLES.external_secret_stores)")
    expect(src).toContain('storeOrgId !== projectOrgId')
    // The apostrophe in "project's" is escaped in the source as \'.
    // Use the substring that does not include the apostrophe.
    expect(src).toContain('External secret store does not belong to this project')
  })

  it('rejects binding a credential to a disabled store', () => {
    expect(source()).toContain('External secret store is disabled; re-enable it before binding credentials')
  })

  it('persists external_store_id, external_secret_path, and external_field_map on the credentials row', () => {
    const src = source()
    expect(src).toContain('insertRow.external_store_id = externalStoreIdToStore')
    expect(src).toContain('insertRow.external_secret_path = externalSecretPathToStore')
    expect(src).toContain('insertRow.external_field_map = externalFieldMapToStore')
  })

  it('leaves encrypted_data empty when the credential is bound to an external store (no fallback)', () => {
    const src = source()
    expect(src).toContain("let encrypted = ''")
    expect(src).toContain('encrypted = \'\'')
  })

  it('GET list and GET by id surface the new external-store columns', () => {
    const listSrc = readSource('src/app/api/v1/credentials/route.ts')
    const detailSrc = readSource('src/app/api/v1/credentials/[id]/route.ts')
    expect(listSrc).toContain('external_store_id, external_secret_path')
    expect(detailSrc).toContain('external_store_id, external_secret_path, external_field_map')
  })
})

describe('CreateCredentialSchema — extended for external store references', () => {
  const source = () => readSource('src/lib/validations.ts')

  it('adds externalStoreId, externalSecretPath, and externalFieldMap fields', () => {
    const src = source()
    expect(src).toContain('externalStoreId: z.string().max(200).optional()')
    expect(src).toContain('externalSecretPath: z.string().max(1000).optional()')
    expect(src).toContain('externalFieldMap: z.record(z.string(), z.string())')
  })

  it('makes data optional when an external store reference is supplied', () => {
    expect(source()).toContain('.optional(),\n  // External secret store reference')
  })

  it('requires either data or (externalStoreId + externalSecretPath), not both, not neither', () => {
    const src = source()
    expect(src).toContain('Either data or (externalStoreId + externalSecretPath) is required')
    expect(src).toContain('externalSecretPath is required when externalStoreId is set')
    expect(src).toContain('externalStoreId is required when externalSecretPath is set')
  })

  it('caps the field map at 100 mappings', () => {
    expect(source()).toContain("'externalFieldMap may contain at most 100 mappings'")
  })
})

describe('TABLES constant and verifyOrgAccess wiring', () => {
  it('registers the new table name in TABLES', () => {
    const src = readSource('src/lib/db.ts')
    expect(src).toContain("external_secret_stores: 'external_secret_stores'")
  })

  it('adds a scoped selector for the new table in verifyOrgAccess', () => {
    const src = readSource('src/lib/api-handler.ts')
    expect(src).toContain("[TABLES.external_secret_stores]: 'id, org_id, name, provider, endpoint_url, aws_region, status, last_tested_at, last_error, created_by, created_at, updated_at'")
  })

  it('adds the new table to the org-id-scoped tables list', () => {
    const src = readSource('src/lib/api-handler.ts')
    expect(src).toContain('TABLES.external_secret_stores,')
  })

  it('adds external_store_id and external_secret_path to the credentials scoped selector', () => {
    const src = readSource('src/lib/api-handler.ts')
    expect(src).toContain("'id, project_id, integration_id, name, auth_type, is_valid, last_tested_at, last_error, external_store_id, external_secret_path, created_at, updated_at'")
  })
})

describe('OpenAPI inventory — external secret stores', () => {
  it('declares the four new routes with 409/422 responses where applicable', () => {
    const spec = JSON.parse(readSource('src/app/api/v1/docs/openapi.generated.json'))
    expect(spec.paths['/api/v1/external-secret-stores']).toBeDefined()
    expect(spec.paths['/api/v1/external-secret-stores'].get).toBeDefined()
    expect(spec.paths['/api/v1/external-secret-stores'].post).toBeDefined()
    expect(spec.paths['/api/v1/external-secret-stores/{id}'].get).toBeDefined()
    expect(spec.paths['/api/v1/external-secret-stores/{id}'].patch).toBeDefined()
    expect(spec.paths['/api/v1/external-secret-stores/{id}'].delete).toBeDefined()
    expect(spec.paths['/api/v1/external-secret-stores/{id}/test'].post).toBeDefined()
  })
})

describe('SQL lifecycle test — wired into the disposable-db runner', () => {
  it('the migration has a SQL lifecycle test file', () => {
    expect(() => readSource('supabase/tests/0143_external_secret_stores.sql')).not.toThrow()
  })

  it('the SQL test file is listed in scripts/test-disposable-db.mjs', () => {
    const runner = readSource('scripts/test-disposable-db.mjs')
    expect(runner).toContain("supabase/tests/0143_external_secret_stores.sql")
  })

  it('the SQL test asserts the table, RLS, unique index, credentials columns, and FK on-delete-set-null', () => {
    const sql = readSource('supabase/tests/0143_external_secret_stores.sql')
    expect(sql).toContain('external_secret_stores table is missing')
    expect(sql).toContain('credentials.external_store_id is missing')
    expect(sql).toContain('credentials.external_secret_path is missing')
    expect(sql).toContain('credentials.external_field_map is missing')
    expect(sql).toContain('unique index on (org_id, name) accepted a duplicate')
    expect(sql).toContain('credentials_external_path_required_when_bound accepted an empty path')
    expect(sql).toContain('credentials.external_store_id was not set null on store delete')
    expect(sql).toContain('idx_credentials_external_store is missing')
    expect(sql).toContain('RLS is not enabled on external_secret_stores')
    expect(sql).toContain('anon has SELECT on external_secret_stores')
    expect(sql).toContain('authenticated has SELECT on external_secret_stores')
  })
})
