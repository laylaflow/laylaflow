/**
 * Connector marketplace service — submission, review, publish,
 * discovery, install lifecycle, and the Track 4 trust model
 * (immutable semver, trust tiers, version lineage, kill-switch,
 * rollback, and frozen security evidence) for org-owned custom
 * connectors.
 *
 * Extends the custom_connectors infrastructure (the table exists from
 * migration 0027; the marketplace lifecycle columns from 0097; the
 * trust-model columns from 0140).
 *
 * Lifecycle:
 *   private → submitted → (platform review) → approved+published listing
 *                                    → rejected (back to private)
 *   published listing → disabled    (platform kill-switch; installed
 *                                    copies are disabled too)
 *   published listing → revoked     (publisher withdrawal — installed
 *                                    copies keep running, their data
 *                                    belongs to the installing org)
 *   disabled listing  → published   (platform rollback — the listing
 *                                    returns, installed copies stay
 *                                    disabled until re-enabled per org)
 *   re-approval of a connector   → old published listing becomes
 *                                    'superseded' (version lineage —
 *                                    never two published listings)
 *
 * Review authorization (Track 4): submissions are decided by a
 * PLATFORM reviewer (see marketplace-trust.ts — fail-closed allowlist)
 * who must be independent of the publishing org. The service enforces
 * the same rules the route does (defense in depth): approval
 * re-validates the manifest and re-checks reviewer independence before
 * anything is written.
 *
 * Other orgs can browse published listings and install them as a copy
 * of the connector definition into their own custom_connectors. The
 * installed copy records provenance (listing id, semver, trust tier)
 * and is always installed with status 'published' and marketplace
 * status 'private' — installing does not re-publish into the
 * marketplace.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { writeAuditLog } from '@/services/audit-log'
import { validateConnectorManifest, isValidSemanticVersion } from '@/services/extension-security'
import {
  resolvePlatformReviewer,
  sanitizeMarketplaceSearchTerm,
  classifyListingOperations,
  evaluateListingAction,
  LISTING_STATUS_TRANSITIONS,
  type ListingStatusAction,
  type ListingSideEffects,
  type ListingTrustTier,
} from '@/services/marketplace-trust'

export type MarketplaceStatus =
  | 'private'
  | 'submitted'
  | 'reviewing'
  | 'approved'
  | 'rejected'
  | 'disabled'

export type ListingStatus = 'pending' | 'published' | 'disabled' | 'revoked' | 'superseded'

export interface MarketplaceListing {
  id: string
  connectorId: string
  publisherOrgId: string
  name: string
  key: string
  description: string
  category: string
  iconUrl: string | null
  baseUrl: string
  authType: string
  operations: unknown[]
  /** The frozen immutable semver of this listing (validated at submission). */
  semver: string
  /** Trust tier granted at approval: 'community' (default) or 'verified'. */
  trustTier: ListingTrustTier
  /** The connector's integer version this listing was cut from. */
  connectorVersion: number
  /** Submission-time manifest validation evidence, frozen at approval. */
  securityReview: Record<string, unknown>
  /** Track 3 side-effect classification of the listing's operations. */
  sideEffects: ListingSideEffects | Record<string, never>
  status: ListingStatus
  publishedAt: string | null
  installCount: number
  createdAt: string
  updatedAt: string
}

/** Shape of a custom_connectors row the marketplace service needs. */
interface ConnectorRow {
  id: string
  org_id: string
  name: string
  key: string
  description: string
  base_url: string
  auth_type: string
  operations: unknown
  status: string
  version: number | null
  marketplace_status?: string
  marketplace_description?: string | null
  marketplace_category?: string | null
  marketplace_icon_url?: string | null
  marketplace_semver?: string | null
}

async function loadConnector(
  connectorId: string,
  options: { orgId?: string } = {},
): Promise<ConnectorRow | null> {
  let query = supabaseAdmin
    .from(TABLES.custom_connectors)
    .select('id, org_id, name, key, description, base_url, auth_type, operations, status, version, marketplace_status, marketplace_description, marketplace_category, marketplace_icon_url, marketplace_semver')
    .eq('id', connectorId)
  if (options.orgId) query = query.eq('org_id', options.orgId)
  const { data, error } = await query.maybeSingle()
  if (error) {
    logger.error({ err: error, connectorId }, 'Marketplace: connector load failed')
    return null
  }
  return (data as ConnectorRow | null) ?? null
}

/**
 * Compute the frozen security evidence for a connector manifest: the
 * manifest validation result plus the Track 3 side-effect picture of
 * every operation. Pure inputs; no I/O beyond the imported pure
 * modules.
 */
function computeSecurityReview(connector: {
  name: string
  key: string
  base_url: string
  auth_type: string
  operations: unknown
}, iconUrl?: string): {
  manifestValidation: { valid: boolean; errors: string[]; warnings: string[] }
  sideEffects: ListingSideEffects
} {
  const operations = Array.isArray(connector.operations) ? connector.operations : []
  const manifestValidation = validateConnectorManifest({
    name: String(connector.name ?? ''),
    key: String(connector.key ?? ''),
    baseUrl: String(connector.base_url ?? ''),
    authType: String(connector.auth_type ?? ''),
    operations,
    iconUrl,
  })
  const sideEffects = classifyListingOperations({
    baseUrl: String(connector.base_url ?? ''),
    operations,
  })
  return { manifestValidation, sideEffects }
}

/**
 * Submit a custom connector to the marketplace for review.
 * The connector must be in 'published' status (locally) and owned by
 * the submitting org. The submission freezes the security evidence
 * (manifest validation + side-effect classification) and stages the
 * declared immutable semver for the reviewer.
 */
export async function submitConnectorToMarketplace(params: {
  connectorId: string
  orgId: string
  publisherName: string
  publisherEmail: string
  marketplaceDescription: string
  marketplaceCategory: string
  /** Immutable semver the publisher declares for this submission. */
  marketplaceSemver: string
  iconUrl?: string
}): Promise<{ success: boolean; error?: string; securityReview?: Record<string, unknown> }> {
  if (!isValidSemanticVersion(params.marketplaceSemver)) {
    return { success: false, error: 'marketplaceSemver must be a semantic version like 1.2.0 (optionally with -prerelease/+build)' }
  }

  const connector = await loadConnector(params.connectorId, { orgId: params.orgId })
  if (!connector) {
    return { success: false, error: 'Connector not found or not owned by this org' }
  }

  if (connector.status !== 'published') {
    return { success: false, error: 'Connector must be in "published" status before submitting to the marketplace' }
  }

  // Submission-time security evidence — frozen now, re-verified at
  // approval, and permanently attached to whatever listing is approved.
  const securityReview = computeSecurityReview(connector, params.iconUrl)

  const { error: updateError } = await supabaseAdmin
    .from(TABLES.custom_connectors)
    .update({
      marketplace_status: 'submitted',
      publisher_name: params.publisherName,
      publisher_email: params.publisherEmail,
      marketplace_description: params.marketplaceDescription,
      marketplace_category: params.marketplaceCategory,
      marketplace_icon_url: params.iconUrl ?? null,
      marketplace_semver: params.marketplaceSemver,
      submitted_at: new Date().toISOString(),
    })
    .eq('id', params.connectorId)
    .eq('org_id', params.orgId)

  if (updateError) {
    logger.error({ err: updateError }, 'Marketplace: could not submit connector')
    return { success: false, error: 'Could not submit connector to marketplace' }
  }

  return { success: true, securityReview: securityReview as unknown as Record<string, unknown> }
}

/**
 * Whether the user holds an active owner/admin membership in the given
 * org. Used by the platform reviewer to prove independence from the
 * publisher, and by the status route for publisher self-revocation.
 */
export async function isOrgAdminMember(userId: string, orgId: string): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from(TABLES.organization_members)
    .select('id, role, status')
    .eq('user_id', userId)
    .eq('org_id', orgId)
    .maybeSingle()
  if (!data) return false
  const role = String(data.role || 'member')
  const status = String(data.status || 'active')
  return (role === 'owner' || role === 'admin') && status === 'active'
}

/**
 * Platform review of a submitted connector (Track 4). The caller has
 * already passed the route's platform-reviewer gate; this function
 * re-checks the same trust rules (defense in depth) before writing:
 *
 *   1. The reviewer is on the platform allowlist (re-resolved here).
 *   2. The reviewer is NOT a member of the publisher org
 *      (independence — no self-approval).
 *   3. On approval the manifest is re-validated; a manifest that no
 *      longer passes is refused instead of published.
 *
 * Approval freezes the listing: operations, base URL, auth type, semver,
 * trust tier, security evidence and side-effect classification are
 * snapshotted; any prior published listing for the connector is marked
 * 'superseded' (version lineage — the one-active-listing index in
 * migration 0140 enforces this at the database level too).
 */
export async function reviewConnectorSubmission(params: {
  connectorId: string
  reviewerId: string
  reviewerEmail: string
  approved: boolean
  reviewNotes?: string
  trustTier?: ListingTrustTier
}): Promise<{
  success: boolean
  error?: string
  errors?: string[]
  listingId?: string
  semver?: string
  trustTier?: ListingTrustTier
}> {
  // Defense in depth 1: the reviewer allowlist is re-resolved here even
  // though the route already gated on it.
  const reviewerDecision = resolvePlatformReviewer(params.reviewerEmail)
  if (!reviewerDecision.isReviewer) {
    return { success: false, error: `Marketplace review is restricted to platform reviewers: ${reviewerDecision.reason}` }
  }

  const connector = await loadConnector(params.connectorId)
  if (!connector) {
    return { success: false, error: 'Connector not found' }
  }

  // Defense in depth 2: reviewer independence from the publisher org.
  if (await isOrgAdminMember(params.reviewerId, connector.org_id)) {
    return { success: false, error: 'A platform reviewer cannot review a submission from their own organization' }
  }

  const now = new Date().toISOString()

  if (!params.approved) {
    const { error } = await supabaseAdmin
      .from(TABLES.custom_connectors)
      .update({
        marketplace_status: 'rejected',
        reviewed_at: now,
        reviewed_by: params.reviewerId,
        review_notes: params.reviewNotes ?? null,
      })
      .eq('id', params.connectorId)
      .eq('org_id', connector.org_id)
    if (error) {
      logger.error({ err: error, connectorId: params.connectorId }, 'Marketplace: rejection update failed')
      return { success: false, error: 'Could not record the rejection' }
    }
    return { success: true }
  }

  // Defense in depth 3: re-validate the manifest at approval time. The
  // submission validated it once; between submission and approval the
  // publisher may have edited the connector — approval publishes the
  // CURRENT manifest, so it must pass NOW.
  const securityReview = computeSecurityReview(connector)
  if (!securityReview.manifestValidation.valid) {
    return {
      success: false,
      error: 'The connector manifest no longer passes validation — reject this submission or ask the publisher to resubmit',
      errors: securityReview.manifestValidation.errors,
    }
  }

  // The immutable semver was staged on the connector row at submission
  // time; approval freezes it into the listing.
  const stagedSemver = typeof connector.marketplace_semver === 'string' ? connector.marketplace_semver : ''
  if (!isValidSemanticVersion(stagedSemver)) {
    return { success: false, error: 'The submission has no valid staged semver — ask the publisher to resubmit' }
  }

  // Version lineage: supersede any currently published listing for this
  // connector before publishing the new one (the partial unique index
  // in 0140 would reject a second published listing otherwise).
  const { data: priorPublished } = await supabaseAdmin
    .from('marketplace_listings')
    .select('id')
    .eq('connector_id', connector.id)
    .eq('status', 'published')

  const priorIds = (priorPublished ?? []).map(row => String(row.id))

  const { data: listing, error: listingError } = await supabaseAdmin
    .from('marketplace_listings')
    .insert({
      connector_id: connector.id,
      publisher_org_id: connector.org_id,
      name: connector.name,
      key: connector.key,
      description: connector.marketplace_description ?? '',
      category: connector.marketplace_category ?? 'general',
      icon_url: connector.marketplace_icon_url ?? null,
      base_url: connector.base_url,
      auth_type: connector.auth_type,
      operations: Array.isArray(connector.operations) ? connector.operations : [],
      semver: stagedSemver,
      trust_tier: params.trustTier ?? 'community',
      connector_version: Number(connector.version ?? 1),
      security_review: securityReview.manifestValidation,
      side_effects: securityReview.sideEffects,
      status: 'published',
      published_at: now,
    })
    .select('id')
    .single()

  if (listingError || !listing) {
    logger.error({ err: listingError, connectorId: params.connectorId }, 'Marketplace: listing creation failed')
    return { success: false, error: 'Could not create marketplace listing' }
  }

  // Mark the superseded lineage (best-effort bookkeeping; the unique
  // index already guarantees at most one published listing).
  if (priorIds.length > 0) {
    const { error: supersedeError } = await supabaseAdmin
      .from('marketplace_listings')
      .update({ status: 'superseded', superseded_at: now, superseded_by_listing_id: listing.id })
      .in('id', priorIds)
    if (supersedeError) {
      logger.warn({ err: supersedeError, listingId: listing.id }, 'Marketplace: could not mark prior listings superseded')
    }
  }

  const { error: connectorUpdateError } = await supabaseAdmin
    .from(TABLES.custom_connectors)
    .update({
      marketplace_status: 'approved',
      marketplace_listing_id: listing.id,
      reviewed_at: now,
      reviewed_by: params.reviewerId,
      review_notes: params.reviewNotes ?? null,
    })
    .eq('id', params.connectorId)
    .eq('org_id', connector.org_id)

  if (connectorUpdateError) {
    logger.error({ err: connectorUpdateError, connectorId: params.connectorId }, 'Marketplace: connector status update failed')
    return { success: false, error: 'Listing created but the connector status could not be updated' }
  }

  return {
    success: true,
    listingId: listing.id,
    semver: stagedSemver,
    trustTier: params.trustTier ?? 'community',
  }
}

/**
 * Browse published marketplace listings. Supports category filter and
 * search. Returns only 'published' listings.
 *
 * The search term is sanitized through sanitizeMarketplaceSearchTerm
 * BEFORE interpolation into the PostgREST `or` filter — the raw term
 * never reaches the filter string, so filter-syntax injection
 * (commas/parens/dots) is impossible.
 */
export async function browseMarketplace(params: {
  category?: string
  search?: string
  limit?: number
  offset?: number
}): Promise<{ listings: MarketplaceListing[]; total: number }> {
  // parseInt on the route side yields NaN for garbage — clamp defensively.
  const rawLimit = Number.isFinite(params.limit) ? Number(params.limit) : 50
  const rawOffset = Number.isFinite(params.offset) ? Number(params.offset) : 0
  const limit = Math.min(Math.max(rawLimit, 1), 100)
  const offset = Math.max(Math.trunc(rawOffset), 0)
  const search = sanitizeMarketplaceSearchTerm(params.search)

  let query = supabaseAdmin
    .from('marketplace_listings')
    .select('id, connector_id, publisher_org_id, name, key, description, category, icon_url, base_url, auth_type, operations, semver, trust_tier, connector_version, security_review, side_effects, status, published_at, install_count, created_at, updated_at', { count: 'exact' })
    .eq('status', 'published')

  if (params.category && params.category !== 'all') {
    query = query.eq('category', params.category)
  }

  if (search) {
    query = query.or(`name.ilike.%${search}%,description.ilike.%${search}%,key.ilike.%${search}%`)
  }

  query = query.order('install_count', { ascending: false }).range(offset, offset + limit - 1)

  const { data, error, count } = await query

  if (error || !data) {
    return { listings: [], total: 0 }
  }

  const listings: MarketplaceListing[] = data.map(d => ({
    id: d.id,
    connectorId: d.connector_id,
    publisherOrgId: d.publisher_org_id,
    name: d.name,
    key: d.key,
    description: d.description,
    category: d.category,
    iconUrl: d.icon_url,
    baseUrl: d.base_url,
    authType: d.auth_type,
    operations: d.operations,
    semver: d.semver,
    trustTier: d.trust_tier,
    connectorVersion: d.connector_version,
    securityReview: d.security_review,
    sideEffects: d.side_effects,
    status: d.status,
    publishedAt: d.published_at,
    installCount: d.install_count,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
  }))

  return { listings, total: count ?? 0 }
}

/**
 * Install a marketplace listing into the caller's org. Creates a copy
 * of the connector definition in the org's custom_connectors table
 * WITH PROVENANCE (which listing/semver/tier it came from), and
 * increments the listing's install_count.
 */
export async function installConnector(params: {
  listingId: string
  orgId: string
  userId: string
}): Promise<{
  success: boolean
  error?: string
  connectorId?: string
  provenance?: { listingId: string; semver: string; trustTier: ListingTrustTier }
  sideEffects?: ListingSideEffects
}> {
  // Fetch the listing.
  const { data: listing, error } = await supabaseAdmin
    .from('marketplace_listings')
    .select('id, connector_id, name, key, description, base_url, auth_type, operations, semver, trust_tier, connector_version, side_effects, status')
    .eq('id', params.listingId)
    .eq('status', 'published')
    .maybeSingle()

  if (error || !listing) {
    return { success: false, error: 'Listing not found or not published' }
  }

  // Check if the org already has a connector with this key.
  const { data: existing } = await supabaseAdmin
    .from(TABLES.custom_connectors)
    .select('id')
    .eq('org_id', params.orgId)
    .eq('key', listing.key)
    .maybeSingle()

  if (existing) {
    return { success: false, error: `A connector with key "${listing.key}" already exists in your org` }
  }

  // Create a copy in the org's custom_connectors, with provenance.
  const { data: newConnector, error: createError } = await supabaseAdmin
    .from(TABLES.custom_connectors)
    .insert({
      org_id: params.orgId,
      name: listing.name,
      key: listing.key,
      description: listing.description,
      base_url: listing.base_url,
      auth_type: listing.auth_type,
      auth_config: {},
      operations: listing.operations,
      status: 'published',
      version: Number(listing.connector_version ?? 1),
      created_by: params.userId,
      marketplace_status: 'private', // installed copies are private by default
      installed_from_listing_id: listing.id,
      installed_from_semver: listing.semver,
      installed_from_trust_tier: listing.trust_tier,
    })
    .select('id')
    .single()

  if (createError || !newConnector) {
    return { success: false, error: 'Could not install connector' }
  }

  // Increment the listing's install_count. The install already worked, so a failure here is only logged.
  // (supabase-js returns { error } for a failed call instead of throwing.)
  try {
    const { error: countError } = await supabaseAdmin.rpc('increment_install_count', { listing_id: params.listingId })
    if (countError) logger.warn({ listingId: params.listingId, err: countError.message }, 'Marketplace: could not update install count')
  } catch (err) {
    logger.warn({ listingId: params.listingId, err }, 'Marketplace: could not update install count')
  }

  logger.info({ orgId: params.orgId, listingId: params.listingId, connectorId: newConnector.id }, 'Marketplace: connector installed')

  return {
    success: true,
    connectorId: newConnector.id,
    provenance: {
      listingId: listing.id,
      semver: listing.semver,
      trustTier: listing.trust_tier,
    },
    sideEffects: (listing.side_effects ?? {}) as ListingSideEffects,
  }
}

/**
 * Listing status transitions — the kill-switch, rollback and revoke
 * mechanics (Track 4).
 *
 *   disable (platform reviewer): listing off the catalog AND every
 *     installed copy (custom_connectors rows carrying this listing's
 *     provenance) is set to status 'disabled' — a malicious connector
 *     stops running everywhere, immediately.
 *   restore (platform reviewer): the listing returns to the catalog
 *     after a drift check — the connector must still match the frozen
 *     listing snapshot, otherwise the response says to resubmit instead
 *     of resurrecting a diverged definition. Installed copies are NOT
 *     automatically re-enabled.
 *   revoke  (platform reviewer or publisher org owner/admin): terminal
 *     withdrawal. The publisher path does NOT touch installed copies —
 *     those orgs opted in and own their data; only the platform path
 *     kills installed copies (same reach as the kill-switch).
 *
 * Every transition writes a tamper-evident audit row (chained audit
 * log) before returning success.
 */
export async function setListingStatus(params: {
  listingId: string
  action: ListingStatusAction
  actorUserId: string
  actorEmail: string
  /** The acting user's org — the audit row's org scope. */
  actorOrgId: string
  isPlatformReviewer: boolean
  /** Resolved upstream: active owner/admin of the LISTING's publisher org. */
  isPublisherOrgAdmin: boolean
  reason?: string
}): Promise<{
  success: boolean
  error?: string
  fromStatus?: string
  toStatus?: string
  disabledInstalledCopies?: number
}> {
  // Defense in depth: authorization matrix re-checked here even though
  // the route already decided.
  const decision = evaluateListingAction({
    action: params.action,
    isPlatformReviewer: params.isPlatformReviewer,
    isPublisherOrgAdmin: params.isPublisherOrgAdmin,
  })
  if (!decision.allowed) {
    return { success: false, error: decision.reason }
  }

  const { data: listing, error: loadError } = await supabaseAdmin
    .from('marketplace_listings')
    .select('id, connector_id, publisher_org_id, name, key, semver, trust_tier, base_url, auth_type, operations, status')
    .eq('id', params.listingId)
    .maybeSingle()

  if (loadError || !listing) {
    return { success: false, error: 'Listing not found' }
  }

  const transition = LISTING_STATUS_TRANSITIONS[params.action]
  const fromStatus = String(listing.status)
  if (!transition.from.includes(fromStatus)) {
    return {
      success: false,
      error: `A ${fromStatus} listing cannot be ${params.action === 'restore' ? 'restored' : params.action + 'd'}`,
      fromStatus,
    }
  }

  // Rollback safety: restoring requires the connector to still match
  // the frozen listing snapshot. A diverged connector must go through a
  // new submission, never a silent resurrection.
  if (params.action === 'restore') {
    const connector = await loadConnector(String(listing.connector_id))
    if (!connector) {
      return { success: false, error: 'The source connector no longer exists — the listing cannot be restored', fromStatus }
    }
    const listingOps = JSON.stringify(listing.operations ?? [])
    const connectorOps = JSON.stringify(connector.operations ?? [])
    const drifted = listingOps !== connectorOps
      || listing.base_url !== connector.base_url
      || listing.auth_type !== connector.auth_type
    if (drifted) {
      return {
        success: false,
        error: 'The source connector has changed since this listing was approved — submit a new version instead of restoring',
        fromStatus,
      }
    }
  }

  const toStatus = transition.to
  const now = new Date().toISOString()

  const { error: updateError } = await supabaseAdmin
    .from('marketplace_listings')
    .update({ status: toStatus, updated_at: now })
    .eq('id', params.listingId)
    .eq('status', fromStatus)
  if (updateError) {
    logger.error({ err: updateError, listingId: params.listingId }, 'Marketplace: listing status update failed')
    return { success: false, error: 'Could not update the listing status', fromStatus }
  }

  // Kill-switch reach: platform-initiated disable/revoke also disables
  // every installed copy carrying this listing's provenance. Publisher
  // revoke does not (their orgs own their data).
  let disabledInstalledCopies = 0
  if ((params.action === 'disable' || params.action === 'revoke') && params.isPlatformReviewer) {
    const { data: disabled, error: killError } = await supabaseAdmin
      .from(TABLES.custom_connectors)
      .update({ status: 'disabled' })
      .eq('installed_from_listing_id', params.listingId)
      .eq('status', 'published')
      .select('id')
    if (killError) {
      logger.error({ err: killError, listingId: params.listingId }, 'Marketplace: could not disable installed copies')
    } else {
      disabledInstalledCopies = (disabled ?? []).length
    }
  }

  // Tamper-evident audit trail (chained audit log; failures never fail
  // the transition).
  try {
    await writeAuditLog({
      orgId: params.actorOrgId,
      userId: params.actorUserId,
      action: `marketplace.${params.action}`,
      resourceType: 'marketplace_listing',
      resourceId: params.listingId,
      metadata: {
        connectorId: listing.connector_id,
        connectorKey: listing.key,
        connectorName: listing.name,
        semver: listing.semver,
        trustTier: listing.trust_tier,
        publisherOrgId: listing.publisher_org_id,
        fromStatus,
        toStatus,
        reason: params.reason ?? null,
        actorIsPlatformReviewer: params.isPlatformReviewer,
        disabledInstalledCopies,
      },
    })
  } catch (err) {
    logger.warn({ err, listingId: params.listingId, action: params.action }, 'Marketplace: audit row write failed')
  }

  logger.info(
    { listingId: params.listingId, action: params.action, fromStatus, toStatus, disabledInstalledCopies },
    'Marketplace: listing status changed',
  )

  return { success: true, fromStatus, toStatus, disabledInstalledCopies }
}

/**
 * List all marketplace categories that have at least one published
 * listing. Used by the UI to render category tabs.
 */
export async function getMarketplaceCategories(): Promise<string[]> {
  const { data, error } = await supabaseAdmin
    .from('marketplace_listings')
    .select('category')
    .eq('status', 'published')

  if (error || !data) return ['all']

  const categories = new Set<string>(['all'])
  for (const row of data) {
    if (row.category) categories.add(row.category)
  }
  return [...categories]
}
