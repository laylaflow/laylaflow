/**
 * Connector marketplace service — submission, review, publish,
 * discovery, and install lifecycle for org-owned custom connectors.
 *
 * Strictly additive: a new file. No existing code is modified.
 * Extends the existing custom_connectors infrastructure (the table
 * already exists from migration 0027; this service adds the
 * marketplace lifecycle on top).
 *
 * Lifecycle:
 *   private → submitted → reviewing → approved → published
 *                                  → rejected (back to private)
 *   published → disabled (by admin)
 *   published → revoked (by publisher)
 *
 * Other orgs can browse published listings and install them as a
 * copy of the connector definition into their own custom_connectors.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { sanitizeSearchTerm } from '@/lib/postgrest-search'

export type MarketplaceStatus =
  | 'private'
  | 'submitted'
  | 'reviewing'
  | 'approved'
  | 'rejected'
  | 'disabled'

export type ListingStatus = 'pending' | 'published' | 'disabled' | 'revoked'

/** Connector states a platform reviewer may act on. Anything else was never submitted, or is already decided. */
const REVIEWABLE_STATUSES: MarketplaceStatus[] = ['submitted', 'reviewing']

/**
 * Marketplace review decides what every tenant can install, so it is a PLATFORM
 * operator action, not an organisation one: every user owns their own org, so an org
 * role proves nothing here. Reviewers are an explicit server-side allowlist of user ids
 * in MARKETPLACE_REVIEWER_USER_IDS (comma- or semicolon-separated). Unset or empty means
 * nobody can review (fail closed).
 */
export function isMarketplaceReviewer(
  userId: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!userId) return false
  const allowed = (env.MARKETPLACE_REVIEWER_USER_IDS || '')
    .split(/[,;]/)
    .map(entry => entry.trim().toLowerCase())
    .filter(Boolean)
  return allowed.includes(userId.toLowerCase())
}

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
  version: number
  status: ListingStatus
  publishedAt: string | null
  installCount: number
  createdAt: string
  updatedAt: string
}

/**
 * Submit a custom connector to the marketplace for review.
 * The connector must be in 'published' status (locally) and owned by
 * the submitting org.
 */
export async function submitConnectorToMarketplace(params: {
  connectorId: string
  orgId: string
  publisherName: string
  publisherEmail: string
  marketplaceDescription: string
  marketplaceCategory: string
  iconUrl?: string
}): Promise<{ success: boolean; error?: string }> {
  // Verify the connector exists and belongs to this org.
  const { data: connector, error } = await supabaseAdmin
    .from(TABLES.custom_connectors)
    .select('id, name, key, description, base_url, auth_type, operations, status, version')
    .eq('id', params.connectorId)
    .eq('org_id', params.orgId)
    .maybeSingle()

  if (error || !connector) {
    return { success: false, error: 'Connector not found or not owned by this org' }
  }

  if (connector.status !== 'published') {
    return { success: false, error: 'Connector must be in "published" status before submitting to the marketplace' }
  }

  // Update the connector's marketplace status to 'submitted'.
  const { error: updateError } = await supabaseAdmin
    .from(TABLES.custom_connectors)
    .update({
      marketplace_status: 'submitted',
      publisher_name: params.publisherName,
      publisher_email: params.publisherEmail,
      marketplace_description: params.marketplaceDescription,
      marketplace_category: params.marketplaceCategory,
      marketplace_icon_url: params.iconUrl ?? null,
      submitted_at: new Date().toISOString(),
    })
    .eq('id', params.connectorId)

  if (updateError) {
    logger.error({ error: updateError }, 'Marketplace: could not submit connector')
    return { success: false, error: 'Could not submit connector to marketplace' }
  }

  return { success: true }
}

/**
 * Admin reviews a submitted connector. Can approve (creates a
 * marketplace listing) or reject (sends back to private).
 */
export async function reviewConnectorSubmission(params: {
  connectorId: string
  reviewerId: string
  approved: boolean
  reviewNotes?: string
}): Promise<{ success: boolean; error?: string; listingId?: string }> {
  // Fetch the connector.
  const { data: connector, error } = await supabaseAdmin
    .from(TABLES.custom_connectors)
    .select('id, org_id, name, key, marketplace_description, marketplace_category, marketplace_icon_url, base_url, auth_type, operations, version, marketplace_status')
    .eq('id', params.connectorId)
    .maybeSingle()

  if (error || !connector) {
    return { success: false, error: 'Connector not found' }
  }

  // Only a connector that was actually submitted can be reviewed.
  const previousStatus = connector.marketplace_status as MarketplaceStatus
  if (!REVIEWABLE_STATUSES.includes(previousStatus)) {
    return { success: false, error: 'Connector is not awaiting review' }
  }

  // Claim the decision atomically: of two concurrent reviews only one still matches the
  // reviewable status, so a connector can never be approved (and listed) twice.
  const { data: claimed, error: claimError } = await supabaseAdmin
    .from(TABLES.custom_connectors)
    .update({
      marketplace_status: params.approved ? 'approved' : 'rejected',
      reviewed_at: new Date().toISOString(),
      reviewed_by: params.reviewerId,
      review_notes: params.reviewNotes ?? null,
    })
    .eq('id', params.connectorId)
    .in('marketplace_status', REVIEWABLE_STATUSES)
    .select('id')
    .maybeSingle()

  if (claimError) {
    logger.error({ error: claimError }, 'Marketplace: could not record review decision')
    return { success: false, error: 'Could not record review decision' }
  }
  if (!claimed) {
    return { success: false, error: 'Connector is not awaiting review' }
  }

  if (params.approved) {
    // Create a marketplace listing.
    const { data: listing, error: listingError } = await supabaseAdmin
      .from('marketplace_listings')
      .insert({
        connector_id: connector.id,
        publisher_org_id: connector.org_id,
        name: connector.name,
        key: connector.key,
        description: connector.marketplace_description || '',
        category: connector.marketplace_category || 'general',
        icon_url: connector.marketplace_icon_url,
        base_url: connector.base_url,
        auth_type: connector.auth_type,
        operations: connector.operations,
        version: connector.version,
        status: 'published',
        published_at: new Date().toISOString(),
      })
      .select('id')
      .single()

    if (listingError || !listing) {
      // Put the connector back so it can be reviewed again.
      await supabaseAdmin
        .from(TABLES.custom_connectors)
        .update({ marketplace_status: previousStatus, reviewed_at: null, reviewed_by: null, review_notes: null })
        .eq('id', params.connectorId)
      return { success: false, error: 'Could not create marketplace listing' }
    }

    // Link the connector to its listing.
    await supabaseAdmin
      .from(TABLES.custom_connectors)
      .update({ marketplace_listing_id: listing.id })
      .eq('id', params.connectorId)

    return { success: true, listingId: listing.id }
  }

  return { success: true }
}

/**
 * Browse published marketplace listings. Supports category filter
 * and search. Returns only 'published' listings.
 */
export async function browseMarketplace(params: {
  category?: string
  search?: string
  limit?: number
  offset?: number
}): Promise<{ listings: MarketplaceListing[]; total: number }> {
  const limit = Number.isFinite(params.limit) ? Math.min(Math.max(Math.trunc(params.limit as number), 1), 100) : 50
  const offset = Number.isFinite(params.offset) ? Math.max(Math.trunc(params.offset as number), 0) : 0
  const search = sanitizeSearchTerm(params.search)

  let query = supabaseAdmin
    .from('marketplace_listings')
    .select('id, connector_id, publisher_org_id, name, key, description, category, icon_url, base_url, auth_type, operations, version, status, published_at, install_count, created_at, updated_at', { count: 'exact' })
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
    version: d.version,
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
 * of the connector definition in the org's custom_connectors table.
 * Increments the listing's install_count.
 */
export async function installConnector(params: {
  listingId: string
  orgId: string
  userId: string
}): Promise<{ success: boolean; error?: string; connectorId?: string }> {
  // Fetch the listing.
  const { data: listing, error } = await supabaseAdmin
    .from('marketplace_listings')
    .select('*')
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

  // Create a copy in the org's custom_connectors.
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
      version: 1,
      created_by: params.userId,
      marketplace_status: 'private', // installed copies are private by default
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

  return { success: true, connectorId: newConnector.id }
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
