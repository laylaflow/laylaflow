/**
 * SDK Node Packages — Gap #1 item 2: "Community/SDK Node Marketplace".
 *
 * "Open up a dead-simple CLI so external developers can publish and
 * share custom TypeScript nodes cleanly."
 *
 * Source-level contract tests for the migration, the service, and the
 * four new API routes. Pure-function unit tests for the manifest + tarball
 * validators live in 250-sdk-node-packages-unit.test.ts.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

function readSource(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8')
}

describe('migration 0155_sdk_node_packages.sql', () => {
  const sql = () => readSource('supabase/migrations/0155_sdk_node_packages.sql')

  it('creates the sdk_node_packages table with the tenant boundary', () => {
    const src = sql()
    expect(src).toContain('create table if not exists sdk_node_packages')
    expect(src).toContain('org_id text not null references organizations(id) on delete cascade')
    expect(src).toContain('key text not null check (key ~ \'^[a-z0-9][a-z0-9_-]{1,79}$\')')
    expect(src).toContain('node_type text not null check (node_type ~ \'^[a-z0-9][a-z0-9_]{0,49}$\')')
  })

  it('validates semver on the version column', () => {
    expect(sql()).toContain("version text not null check (version ~ '^(0|[1-9]\\d*)")
  })

  it('enforces runtime ∈ {quickjs, node_vm}', () => {
    expect(sql()).toContain("runtime text not null default 'quickjs' check (runtime in ('quickjs', 'node_vm'))")
  })

  it('records tarball metadata (sha256, bytes, storage path)', () => {
    const src = sql()
    expect(src).toContain('tarball_sha256 text not null check (length(tarball_sha256) = 64)')
    expect(src).toContain('tarball_bytes integer not null check (tarball_bytes > 0 and tarball_bytes <= 5000000)')
    expect(src).toContain('tarball_storage_path text not null check (length(tarball_storage_path) <= 500)')
  })

  it('has the marketplace lifecycle status', () => {
    expect(sql()).toContain("status text not null default 'draft' check (status in ('draft', 'submitted', 'reviewing', 'approved', 'rejected', 'published', 'disabled', 'revoked'))")
  })

  it('enforces unique (key, version) so the same version cannot be published twice', () => {
    expect(sql()).toContain('create unique index if not exists idx_sdk_node_packages_key_version')
    expect(sql()).toContain('on sdk_node_packages (key, version)')
  })

  it('enforces unique (key, node_type) so a package key maps to exactly one node type', () => {
    expect(sql()).toContain('create unique index if not exists idx_sdk_node_packages_key_node_type')
    expect(sql()).toContain('on sdk_node_packages (key, node_type)')
  })

  it('enables RLS with the publisher (is_org_member) and published-read policies', () => {
    const src = sql()
    expect(src).toContain('alter table sdk_node_packages enable row level security')
    expect(src).toContain('is_org_member(org_id)')
    expect(src).toContain("status = 'published'")
  })

  it('revokes the public/anon roles; grants select to authenticated', () => {
    const src = sql()
    expect(src).toContain('revoke all on public.sdk_node_packages from public, anon')
    expect(src).toContain('grant select on public.sdk_node_packages to authenticated')
  })

  it('sets the updated_at trigger on the new table', () => {
    const src = sql()
    expect(src).toContain('sdk_node_packages_set_updated_at')
    expect(src).toContain('before update on sdk_node_packages')
    expect(src).toContain('execute function public.set_updated_at()')
  })
})

describe('sdk-node-packages service — source contract', () => {
  const source = () => readSource('src/services/sdk-node-packages.ts')

  it('exports the five public functions and the result interfaces', () => {
    const src = source()
    expect(src).toContain('export async function submitSdkNodePackage')
    expect(src).toContain('export async function browseSdkNodePackages')
    expect(src).toContain('export async function getSdkNodePackage')
    expect(src).toContain('export async function reviewSdkNodePackage')
    expect(src).toContain('export async function installSdkNodePackage')
    expect(src).toContain('export function validateSdkManifest')
    expect(src).toContain('export function validateSdkTarball')
    expect(src).toContain('export interface SdkNodePackage')
    expect(src).toContain('export interface SdkManifest')
    expect(src).toContain('export type SdkPackageStatus')
  })

  it('exports the size bounds and the built-in node types set', () => {
    const src = source()
    expect(src).toContain('export const SDK_MAX_TARBALL_BYTES')
    expect(src).toContain('export const SDK_MAX_README_BYTES')
    expect(src).toContain('export const SDK_MAX_MANIFEST_BYTES')
    expect(src).toContain('export const SDK_BUILTIN_NODE_TYPES')
  })

  it('bounds the tarball at 5 MB', () => {
    expect(source()).toContain('MAX_TARBALL_BYTES = 5 * 1024 * 1024')
  })

  it('checks for (key, version) conflict before insert', () => {
    const src = source()
    expect(src).toContain(".eq('key', params.manifest.key)")
    expect(src).toContain(".eq('version', params.manifest.version)")
  })

  it('checks for (key, nodeType) conflict before insert', () => {
    const src = source()
    expect(src).toContain(".eq('key', params.manifest.key)")
    expect(src).toContain('is already registered to a different node type')
  })

  it('validateSdkManifest rejects built-in node types (no shadowing)', () => {
    const src = source()
    expect(src).toContain('BUILTIN_NODE_TYPES.has(m.nodeType)')
    expect(src).toContain('is a built-in node type and cannot be shadowed')
  })

  it('validateSdkManifest rejects entryPoint with path traversal (../) or leading /', () => {
    const src = source()
    expect(src).toContain("m.entryPoint.startsWith('/')")
    expect(src).toContain("m.entryPoint.includes('..')")
  })

  it('validateSdkManifest warns on node_vm runtime (QuickJS is the safe default)', () => {
    expect(source()).toContain("runtime 'node_vm' runs the executor in a node:vm sandbox with restricted globals")
  })

  it('validateSdkTarball checks the gzip magic number (1f 8b)', () => {
    const src = source()
    expect(src).toContain('tarball[0] !== 0x1f')
    expect(src).toContain('tarball[1] !== 0x8b')
  })

  it('validateSdkTarball computes the SHA-256 hash for storage', () => {
    expect(source()).toContain("crypto.createHash('sha256').update(tarball).digest('hex')")
  })

  it('reviewSdkNodePackage only reviews packages in submitted or reviewing status', () => {
    expect(source()).toContain(".in('status', ['submitted', 'reviewing'])")
  })

  it('installSdkNodePackage only installs published packages', () => {
    expect(source()).toContain(".eq('status', 'published')")
  })

  it('installSdkNodePackage increments install_count (best-effort, non-blocking)', () => {
    expect(source()).toContain('increment_sdk_node_package_install_count')
  })

  it('getSdkNodePackage only returns non-published packages to the publisher org', () => {
    const src = source()
    expect(src).toContain("pkg.status !== 'published' && pkg.orgId !== params.orgId")
  })
})

describe('GET/POST /api/v1/sdk-node-packages — route contract', () => {
  const source = () => readSource('src/app/api/v1/sdk-node-packages/route.ts')

  it('uses the shared handler wrapper and exports GET + POST', () => {
    const src = source()
    expect(src).toContain('const handlers = createHandlers({')
    expect(src).toContain('export const { GET, POST } = handlers')
  })

  it('GET lists only published packages', () => {
    expect(source()).toContain(".eq('status', 'published')")
  })

  it('POST is gated to owner/admin only', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })

  it('POST bounds the request body to 8 MB', () => {
    expect(source()).toContain('readBoundedRequestJson(req, MAX_BODY_BYTES)')
    expect(source()).toContain('MAX_BODY_BYTES = 8 * 1024 * 1024')
  })

  it('POST requires manifest and tarballBase64', () => {
    const src = source()
    expect(src).toContain('manifest is required and must be a JSON object')
    expect(src).toContain('tarballBase64 is required (base64-encoded gzipped tar)')
  })

  it('POST validates the manifest via validateSdkManifest', () => {
    expect(source()).toContain('validateSdkManifest(manifestRaw)')
  })

  it('POST decodes and validates the tarball via validateSdkTarball', () => {
    expect(source()).toContain('validateSdkTarball(tarball)')
  })

  it('POST uploads the tarball to Supabase Storage at <orgId>/<key>/<version>/<sha256>.tar.gz', () => {
    const src = source()
    expect(src).toContain('${ctx.orgId}/${manifest.key}/${manifest.version}/${tarballValidation.sha256}.tar.gz')
    expect(src).toContain("from('sdk-node-packages')")
  })

  it('POST cleans up the uploaded tarball on a failed insert (no orphan in Storage)', () => {
    const src = source()
    expect(src).toContain('await supabaseAdmin.storage.from(\'sdk-node-packages\').remove([storagePath])')
  })

  it('POST delegates to submitSdkNodePackage', () => {
    expect(source()).toContain('submitSdkNodePackage({')
  })
})

describe('GET /api/v1/sdk-node-packages/{id} — route contract', () => {
  const source = () => readSource('src/app/api/v1/sdk-node-packages/[id]/route.ts')

  it('uses the shared handler wrapper and exports GET', () => {
    expect(source()).toContain('export const { GET } = handlers')
  })

  it('delegates to getSdkNodePackage', () => {
    expect(source()).toContain('getSdkNodePackage({ id, orgId: ctx.orgId })')
  })

  it('returns 404 when the package is not found', () => {
    expect(source()).toContain("notFound('SDK node package not found')")
  })
})

describe('POST /api/v1/sdk-node-packages/{id}/install — route contract', () => {
  const source = () => readSource('src/app/api/v1/sdk-node-packages/[id]/install/route.ts')

  it('is gated to member-and-above', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
  })

  it('delegates to installSdkNodePackage', () => {
    expect(source()).toContain('installSdkNodePackage({ packageId: id, orgId: ctx.orgId })')
  })

  it('returns 404 when the package is not found', () => {
    expect(source()).toContain('notFound(result.error)')
  })
})

describe('POST /api/v1/sdk-node-packages/{id}/review — route contract', () => {
  const source = () => readSource('src/app/api/v1/sdk-node-packages/[id]/review/route.ts')

  it('is gated to owner/admin only', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })

  it('is restricted to platform operators, with a 404 for everyone else (no self-approval by customer admins)', () => {
    const src = source()
    expect(src).toContain("if (!isPlatformOperator(ctx.email)) return notFound()")
    expect(src.indexOf('isPlatformOperator(ctx.email)')).toBeLessThan(src.indexOf('requireOrgRole(ctx'))
    expect(src.indexOf('isPlatformOperator(ctx.email)')).toBeLessThan(src.indexOf('reviewSdkNodePackage({'))
  })

  it('requires approved to be a boolean', () => {
    expect(source()).toContain('approved must be a boolean (true or false)')
  })

  it('delegates to reviewSdkNodePackage', () => {
    expect(source()).toContain('reviewSdkNodePackage({ packageId: id, approved, reviewerUserId: ctx.userId })')
  })
})

describe('TABLES constant — registers the new table', () => {
  it('registers sdk_node_packages in TABLES', () => {
    expect(readSource('src/lib/db.ts')).toContain("sdk_node_packages: 'sdk_node_packages'")
  })
})

describe('OpenAPI inventory — SDK node packages routes', () => {
  it('declares the four new routes', () => {
    const spec = JSON.parse(readSource('src/app/api/v1/docs/openapi.generated.json'))
    expect(spec.paths['/api/v1/sdk-node-packages']).toBeDefined()
    expect(spec.paths['/api/v1/sdk-node-packages'].get).toBeDefined()
    expect(spec.paths['/api/v1/sdk-node-packages'].post).toBeDefined()
    expect(spec.paths['/api/v1/sdk-node-packages/{id}'].get).toBeDefined()
    expect(spec.paths['/api/v1/sdk-node-packages/{id}/install'].post).toBeDefined()
    expect(spec.paths['/api/v1/sdk-node-packages/{id}/review'].post).toBeDefined()
  })
})
