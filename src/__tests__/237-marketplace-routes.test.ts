/**
 * 237 — Marketplace routes + service (Track 4) — contract tests.
 *
 * The marketplace's trust boundaries are enforced across four routes and
 * one service. These tests pin the wiring by reading the route/service
 * sources (the established pattern of this suite — the routes need a
 * live Supabase to execute, but the SECURITY WIRING is static text that
 * must never drift):
 *
 *   - review: platform-reviewer gate (NOT org role), reviewer
 *     independence, approval-time manifest re-validation, audit.
 *   - submit: semver declaration, org-scoped ownership, manifest
 *     validation before persist, rate limit, person-only.
 *   - install: provenance on every install, owner/admin gate, rate
 *     limit, side-effect disclosure in the response.
 *   - status: kill-switch reach into installed copies, drift-checked
 *     restore, publisher-scoped revoke, audit rows.
 *   - service: lineage (supersede before publish), sanitized browse
 *     search, listing immutability invariants.
 */

import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

function readSource(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8')
}

describe('POST /api/v1/marketplace/review — platform reviewer trust boundary', () => {
  const source = readSource('src/app/api/v1/marketplace/review/route.ts')

  it('goes through createHandlers (route-guards contract)', () => {
    expect(source).toContain('createHandlers')
    expect(source).toContain("export const { POST } = handlers")
  })

  it('no longer gates on the caller org role — the pre-Track-4 self-approval hole', () => {
    expect(source).not.toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(source).not.toContain("requireOrgRole(ctx, ['owner','admin'])")
  })

  it('gates on the platform reviewer allowlist, fail-closed', () => {
    expect(source).toContain('resolvePlatformReviewer(ctx.email)')
    expect(source).toContain('forbidden(')
  })

  it('enforces reviewer independence before deciding', () => {
    // The route resolves the publisher org and refuses a reviewer who is
    // a member of it.
    expect(source).toContain("from(TABLES.organization_members)")
    expect(source).toContain("eq('user_id', ctx.userId)")
    expect(source).toContain("eq('org_id', connector.org_id)")
    expect(source).toContain('cannot review a submission from their own organization')
  })

  it('audits every decision through the tamper-evident audit log', () => {
    expect(source).toContain('writeAuditLog')
    expect(source).toContain("'marketplace.approved'")
    expect(source).toContain("'marketplace.rejected'")
  })

  it('validates the trust tier through the pure module', () => {
    expect(source).toContain('resolveApprovalTrustTier')
  })
})

describe('reviewConnectorSubmission service — defense in depth and lineage', () => {
  const source = readSource('src/services/marketplace-service.ts')

  it('re-resolves the reviewer allowlist inside the service too', () => {
    expect(source).toContain('resolvePlatformReviewer(params.reviewerEmail)')
  })

  it('re-checks reviewer independence inside the service', () => {
    expect(source).toContain('isOrgAdminMember(params.reviewerId, connector.org_id)')
    expect(source).toContain('A platform reviewer cannot review a submission from their own organization')
  })

  it('re-validates the manifest at approval time and refuses a stale-invalid manifest', () => {
    expect(source).toContain('const securityReview = computeSecurityReview(connector)')
    expect(source).toContain('no longer passes validation')
  })

  it('requires a valid staged semver before any listing is created', () => {
    expect(source).toContain('isValidSemanticVersion(stagedSemver)')
  })

  it('publishes through the transactional RPC instead of racing the partial unique index', () => {
    expect(source).toContain("rpc('publish_marketplace_listing'")
    expect(source).toContain('p_connector_id: connector.id')
    expect(source).toContain('p_listing: {')
  })

  it('freezes the side-effect classification into the listing', () => {
    expect(source).toContain('side_effects: securityReview.sideEffects')
  })

  it('freezes the security evidence into the listing', () => {
    expect(source).toContain('security_review: securityReview.manifestValidation')
  })

  it('updates the connector pointer and reviewer metadata in the same publish transaction', () => {
    expect(source).toContain("rpc('publish_marketplace_listing'")
    expect(source).toContain('p_reviewer_id: params.reviewerId')
    expect(source).toContain('p_review_notes: params.reviewNotes ?? null')
  })
})

describe('POST /api/v1/marketplace/submit — declared semver and pre-persist validation', () => {
  const source = readSource('src/app/api/v1/marketplace/submit/route.ts')

  it('requires the immutable semver declaration', () => {
    expect(source).toContain('marketplaceSemver is required')
  })

  it('validates the manifest BEFORE the submission is persisted', () => {
    expect(source).toContain('validateConnectorManifest')
    expect(source.indexOf('validateConnectorManifest')).toBeLessThan(source.indexOf('submitConnectorToMarketplace({'))
  })

  it('scopes the pre-validation connector load to the caller org', () => {
    expect(source).toContain(".eq('org_id', ctx.orgId)")
  })

  it('rate limits submissions per org and denies API tokens', () => {
    expect(source).toContain('marketplace-submit:')
    expect(source).toContain('ctx.apiTokenId')
  })

  it('audits submissions', () => {
    expect(source).toContain("'marketplace.submitted'")
  })
})

describe('submitConnectorToMarketplace service — evidence freeze', () => {
  const source = readSource('src/services/marketplace-service.ts')

  it('stages the semver on the connector row for approval to freeze', () => {
    expect(source).toContain('marketplace_semver: params.marketplaceSemver')
  })

  it('computes and stores the security evidence at submission time', () => {
    expect(source).toContain('computeSecurityReview(connector')
    expect(source).toContain('classifyListingOperations')
  })

  it('rejects an invalid semver before touching the database', () => {
    const fn = source.slice(source.indexOf('export async function submitConnectorToMarketplace'))
    const head = fn.slice(0, fn.indexOf('await loadConnector'))
    expect(head).toContain('isValidSemanticVersion(params.marketplaceSemver)')
  })
})

describe('POST /api/v1/marketplace/install — provenance and disclosure', () => {
  const source = readSource('src/app/api/v1/marketplace/install/route.ts')

  it('keeps the owner/admin org gate', () => {
    expect(source).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
  })

  it('denies API service tokens — installs are person actions', () => {
    expect(source).toContain('ctx.apiTokenId')
  })

  it('rate limits installs per org', () => {
    expect(source).toContain('marketplace-install:')
  })

  it('returns provenance and the frozen side-effect summary to the installer', () => {
    expect(source).toContain('provenance: result.provenance')
    expect(source).toContain('sideEffects: result.sideEffects')
  })

  it('audits installs', () => {
    expect(source).toContain("'marketplace.installed'")
  })
})

describe('installConnector service — provenance columns and version pinning', () => {
  const source = readSource('src/services/marketplace-service.ts')

  it('records which listing, semver and trust tier the copy came from', () => {
    expect(source).toContain('installed_from_listing_id: listing.id')
    expect(source).toContain('installed_from_semver: listing.semver')
    expect(source).toContain('installed_from_trust_tier: listing.trust_tier')
  })

  it('only installs from published listings', () => {
    const fn = source.slice(source.indexOf('export async function installConnector'))
    expect(fn.slice(0, fn.indexOf('export async function setListingStatus'))).toContain(".eq('status', 'published')")
  })
})

describe('POST /api/v1/marketplace/listings/[listingId]/status — kill-switch mechanics', () => {
  const source = readSource('src/app/api/v1/marketplace/listings/[listingId]/status/route.ts')

  it('goes through createHandlers (route-guards contract)', () => {
    expect(source).toContain('createHandlers')
    expect(source).toContain("export const { POST } = handlers")
  })

  it('resolves the platform reviewer fail-closed and pre-checks the pure matrix', () => {
    expect(source).toContain('resolvePlatformReviewer(ctx.email)')
    expect(source).toContain('evaluateListingAction')
  })

  it('denies API service tokens', () => {
    expect(source).toContain('ctx.apiTokenId')
  })

  it('resolves publisher-org adminship scoped to the listing publisher org', () => {
    expect(source).toContain('isOrgAdminMember(ctx.userId, String(listing.publisher_org_id))')
  })
})

describe('setListingStatus service — kill-switch reach and rollback safety', () => {
  const source = readSource('src/services/marketplace-service.ts')

  it('re-checks the authorization matrix inside the service (defense in depth)', () => {
    expect(source).toContain('evaluateListingAction({')
  })

  it('validates the transition against the pure matrix', () => {
    expect(source).toContain('LISTING_STATUS_TRANSITIONS[params.action]')
    expect(source).toContain('transition.from.includes(fromStatus)')
  })

  it('platform disable/revoke disables installed copies through provenance', () => {
    expect(source).toContain(".eq('installed_from_listing_id', params.listingId)")
    expect(source).toContain('disabledInstalledCopies')
  })

  it('restore drift-checks the connector against the frozen listing snapshot', () => {
    expect(source).toContain('listingOps !== connectorOps')
    expect(source).toContain('has changed since this listing was approved')
  })

  it('writes a tamper-evident audit row for every transition', () => {
    expect(source).toContain('writeAuditLog')
    expect(source).toContain("`marketplace.${params.action}`")
    expect(source).toContain("resourceType: 'marketplace_listing'")
  })

  it('update is conditional on the observed status (no lost update)', () => {
    expect(source).toContain(".eq('status', fromStatus)")
  })
})

describe('browseMarketplace service — injection-free search and disclosure', () => {
  const source = readSource('src/services/marketplace-service.ts')

  it('sanitizes the search term BEFORE interpolating it into the PostgREST filter', () => {
    expect(source).toContain('sanitizeMarketplaceSearchTerm(params.search)')
    const browse = source.slice(source.indexOf('export async function browseMarketplace'))
    const interpolation = browse.indexOf('name.ilike.%${search}')
    const sanitize = browse.indexOf('sanitizeMarketplaceSearchTerm')
    expect(sanitize).toBeGreaterThan(-1)
    expect(interpolation).toBeGreaterThan(sanitize)
  })

  it('selects the trust model columns for the catalog', () => {
    expect(source).toContain('semver, trust_tier, connector_version, security_review, side_effects')
  })

  it('clamps pagination defensively', () => {
    expect(source).toContain('Number.isFinite(params.limit)')
    expect(source).toContain('Number.isFinite(params.offset)')
  })
})

describe('migration 0140 — the database-level invariants exist', () => {
  const migration = readSource('supabase/migrations/0140_marketplace_trust_tiers.sql')

  it('widens the listing status machine with superseded', () => {
    expect(migration).toContain("'superseded'")
    expect(migration).toContain('drop constraint if exists marketplace_listings_status_check')
  })

  it('adds the trust model columns to listings', () => {
    expect(migration).toContain('add column if not exists semver')
    expect(migration).toContain("add column if not exists trust_tier text not null default 'community'")
    expect(migration).toContain('add column if not exists security_review jsonb')
    expect(migration).toContain('add column if not exists side_effects jsonb')
    expect(migration).toContain('add column if not exists superseded_by_listing_id')
  })

  it('enforces exactly one published listing per connector', () => {
    expect(migration).toContain('create unique index if not exists marketplace_listings_one_active_per_connector')
    expect(migration).toContain('where status = \'published\'')
  })

  it('collapses historical duplicate published listings deterministically', () => {
    expect(migration).toContain('set status = \'superseded\'')
    expect(migration).toContain('(newer.created_at, newer.id) > (older.created_at, older.id)')
  })

  it('adds install provenance columns to custom_connectors', () => {
    expect(migration).toContain('add column if not exists installed_from_listing_id')
    expect(migration).toContain('add column if not exists installed_from_semver')
    expect(migration).toContain('add column if not exists installed_from_trust_tier')
    expect(migration).toContain('add column if not exists marketplace_semver')
  })
})

describe('marketplace-trust imports stay honest — one classifier, no forks', () => {
  it('the trust module classifies through the Track 3 side-effect module', () => {
    const source = readSource('src/services/marketplace-trust.ts')
    expect(source).toContain("from '@/services/workflow-side-effects'")
    expect(source).toContain('classifyHttpSideEffect')
    // No second HTTP classifier is written here.
    expect(source).not.toContain('function classifyHttp')
    expect(source).not.toContain("new Set(['api.stripe.com'")
  })

  it('the marketplace service pulls its decisions from the pure trust module', () => {
    const source = readSource('src/services/marketplace-service.ts')
    expect(source).toContain("from '@/services/marketplace-trust'")
    expect(source).toContain('sanitizeMarketplaceSearchTerm')
    expect(source).toContain('evaluateListingAction')
  })
})


describe('migration 0141 — atomic marketplace publish', () => {
  const migration = readSource('supabase/migrations/0141_atomic_marketplace_publish.sql')
  const service = readSource('src/services/marketplace-service.ts')

  it('locks the source connector and verifies the validated snapshot has not drifted', () => {
    expect(migration).toContain('for update')
    expect(migration).toContain('changed after manifest validation')
    expect(migration).toContain("marketplace_status <> 'submitted'")
  })

  it('supersedes before inserting the replacement inside the same transaction', () => {
    const supersede = migration.indexOf("set status = 'superseded'")
    const insert = migration.indexOf('insert into public.marketplace_listings')
    expect(supersede).toBeGreaterThan(-1)
    expect(insert).toBeGreaterThan(supersede)
    expect(migration).toContain('superseded_by_listing_id = v_listing_id')
  })

  it('updates the connector listing pointer within the transaction', () => {
    expect(migration).toContain('marketplace_listing_id = v_listing_id')
    expect(migration).toContain("marketplace_status = 'approved'")
    expect(migration).toContain('reviewed_by = p_reviewer_id')
  })

  it('restricts the RPC to service_role', () => {
    expect(migration).toContain('from public;')
    expect(migration).toContain('from anon, authenticated')
    expect(migration).toContain('to service_role')
  })

  it('the application calls the RPC and does not perform split listing writes', () => {
    expect(service).toContain("rpc('publish_marketplace_listing'")
    const review = service.slice(service.indexOf('export async function reviewConnectorSubmission'))
    const browse = review.slice(0, review.indexOf('export async function browseMarketplace'))
    expect(browse).not.toContain(".from('marketplace_listings')\n    .insert(")
    expect(browse).not.toContain(".from('marketplace_listings')\n      .update(")
  })
})
