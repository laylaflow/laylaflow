// Marketplace listing CRUD on top of the pure sanitizer. This module owns the
// publish pipeline's database half: ownership verification, slug handling,
// version numbering and the seller/reviewer authorization rules.
//
// Authorization model:
//  - A listing is created by an owner or admin of the SELLER organization,
//    from a workflow that belongs to that same organization. The snapshot is
//    sanitized at create time; the raw definition never leaves this module.
//  - Adding a version is seller-only, and the same artifact cannot be
//    released twice (the listing's unique checksum index refuses it).
//  - Publishing a PAID version requires an independent platform reviewer
//    (the connector marketplace's allowlist — a seller can never approve
//    their own paid listing). A FREE listing is promoted by its own seller:
//    no money changes hands, and the sanitizer is the gate.
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { sanitizeWorkflowForMarketplace, type MarketplaceBlocked, type MarketplaceSanitized } from './marketplace-publisher'
import { resolvePlatformReviewer } from './marketplace-trust'

export interface ListingSummary {
  id: string
  seller_org_id?: string
  slug: string
  title: string
  tagline: string | null
  category: string
  tags: string[]
  pricing_model: 'free' | 'one_time'
  price_ngn_kobo: number | null
  price_usd_cents: number | null
  status: string
  install_count: number
  rating_avg: string | null
  published_version_id: string | null
  created_at: string
  updated_at: string
}

export type PublishDecision = { allowed: true; reviewer: boolean } | { allowed: false; reason: string }

/** Who may promote a version of this listing. Sellers promote their free listings; an independent reviewer promotes paid ones. */
export function decidePublishAuthorization(input: { listingSellerOrgId: string; callerOrgId: string; callerRole: string; callerEmail: string; pricingModel: string }): PublishDecision {
  if (input.pricingModel === 'free') {
    if (input.callerOrgId !== input.listingSellerOrgId) return { allowed: false, reason: 'Only the seller organization can publish its free listing' }
    if (!['owner', 'admin'].includes(input.callerRole)) return { allowed: false, reason: 'Only owners and admins can publish the listing' }
    return { allowed: true, reviewer: false }
  }
  const decision = resolvePlatformReviewer(input.callerEmail)
  if (!decision.isReviewer) return { allowed: false, reason: decision.reason }
  return { allowed: true, reviewer: true }
}

/** Verify the workflow belongs to the seller's organization (workflow → project → org). */
export async function loadOwnedListingSource(workflowId: string, orgId: string): Promise<{ ok: true; workflow: { id: string; name: string; definition: unknown } } | { ok: false; reason: string }> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.workflows)
    .select('id, name, definition, projects!inner(org_id)')
    .eq('id', workflowId)
    .maybeSingle()
  if (error) return { ok: false, reason: 'Could not look up the workflow' }
  const row = data as { id: string; name: string; definition: unknown; projects: { org_id: string } } | null
  if (!row) return { ok: false, reason: 'Workflow not found' }
  if (String(row.projects?.org_id) !== orgId) return { ok: false, reason: 'The workflow belongs to another organization' }
  return { ok: true, workflow: { id: row.id, name: row.name, definition: row.definition } }
}

export function slugifyTitle(title: string): string {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
  const stem = base.length >= 3 ? base : 'listing'
  return `${stem}-${crypto.randomUUID().slice(0, 8)}`
}

async function nextVersionNumber(listingId: string): Promise<number> {
  const { data } = await supabaseAdmin
    .from(TABLES.marketplace_listing_versions)
    .select('version_number')
    .eq('listing_id', listingId)
    .order('version_number', { ascending: false })
    .limit(1)
    .maybeSingle()
  const current = (data as { version_number: number } | null)?.version_number ?? 0
  return Number(current) + 1
}

export interface CreateListingResult {
  ok: true
  listing: ListingSummary
  versionId: string
  sanitized: MarketplaceSanitized
}

export type ListingFailure = { ok: false; status: 400 | 403 | 404 | 409; message: string }

/** Create a listing plus its first sanitized version from a source workflow. */
export async function createMarketplaceListing(input: {
  sellerOrgId: string
  userId: string
  sourceWorkflowId: string
  slug?: string
  title: string
  tagline?: string
  descriptionMd?: string
  category?: string
  tags?: string[]
  pricingModel: 'free' | 'one_time'
  priceNgnKobo?: number
  priceUsdCents?: number
}): Promise<CreateListingResult | ListingFailure> {
  if (input.pricingModel === 'one_time' && !input.priceNgnKobo && !input.priceUsdCents) {
    return { ok: false, status: 400, message: 'A paid listing needs at least one price (NGN or USD)' }
  }
  const source = await loadOwnedListingSource(input.sourceWorkflowId, input.sellerOrgId)
  if (!source.ok) return { ok: false, status: source.reason === 'Workflow not found' ? 404 : 403, message: source.reason }

  const sanitized = sanitizeWorkflowForMarketplace(source.workflow.definition)
  if (!sanitized.ok) {
    return { ok: false, status: 400, message: `The workflow cannot be published: ${sanitized.findings[0]}` }
  }

  const slug = input.slug ?? slugifyTitle(input.title)
  const { data: existingSlug } = await supabaseAdmin
    .from(TABLES.workflow_marketplace_listings)
    .select('id')
    .eq('slug', slug)
    .maybeSingle()
  if (existingSlug) return { ok: false, status: 409, message: 'That address is already taken' }

  const { data: listing, error: listingError } = await supabaseAdmin
    .from(TABLES.workflow_marketplace_listings)
    .insert({
      seller_org_id: input.sellerOrgId,
      created_by: input.userId,
      source_workflow_id: source.workflow.id,
      slug,
      title: input.title,
      tagline: input.tagline ?? '',
      description_md: input.descriptionMd ?? '',
      category: input.category ?? 'Automation',
      tags: input.tags ?? [],
      pricing_model: input.pricingModel,
      price_ngn_kobo: input.priceNgnKobo ?? null,
      price_usd_cents: input.priceUsdCents ?? null,
      status: 'pending_review',
    })
    .select('id, slug, title, tagline, category, tags, pricing_model, price_ngn_kobo, price_usd_cents, status, install_count, rating_avg, published_version_id, created_at, updated_at')
    .single()
  if (listingError || !listing) {
    logger.warn({ err: listingError }, 'Marketplace listing insert failed')
    return { ok: false, status: 400, message: 'Could not create the listing' }
  }

  const version = await insertListingVersion({
    listingId: String(listing.id),
    sourceWorkflowId: source.workflow.id,
    sanitized,
    changelog: 'Initial release',
  })
  if (!version.ok) {
    // Do not leave an orphan listing behind: the first version is mandatory.
    await supabaseAdmin.from(TABLES.workflow_marketplace_listings).delete().eq('id', String(listing.id))
    return version
  }
  return { ok: true, listing: listing as ListingSummary, versionId: version.versionId, sanitized }
}

export type InsertVersionResult = { ok: true; versionId: string; versionNumber: number; sanitized: MarketplaceSanitized } | { ok: false; status: 400 | 409; message: string }

/** Insert the next immutable sanitized version of a listing. */
export async function insertListingVersion(input: {
  listingId: string
  sourceWorkflowId: string
  sanitized: MarketplaceSanitized
  changelog: string
}): Promise<InsertVersionResult> {
  const versionNumber = await nextVersionNumber(input.listingId)
  const { data, error } = await supabaseAdmin
    .from(TABLES.marketplace_listing_versions)
    .insert({
      listing_id: input.listingId,
      version_number: versionNumber,
      sanitized_definition: {
        nodes: input.sanitized.definition.nodes,
        edges: input.sanitized.definition.edges,
        variables: input.sanitized.definition.variables,
      },
      required_integrations: input.sanitized.required_integrations,
      required_credentials: input.sanitized.required_credentials,
      required_variables: input.sanitized.required_variables,
      required_data_stores: input.sanitized.required_data_stores,
      checksum_sha256: input.sanitized.checksum_sha256,
      changelog: input.changelog,
      review_status: 'pending',
    })
    .select('id, version_number')
    .single()
  if (error) {
    if ((error as { code?: string }).code === '23505') {
      return { ok: false, status: 409, message: 'This exact artifact was already released as a version of this listing' }
    }
    logger.warn({ err: error }, 'Marketplace listing version insert failed')
    return { ok: false, status: 400, message: 'Could not save the listing version' }
  }
  return { ok: true, versionId: String(data.id), versionNumber: Number(data.version_number), sanitized: input.sanitized }
}

/** Load a listing by slug (published rows for buyers; sellers also see their own drafts via the caller check). */
export async function loadListingBySlug(slug: string, viewerOrgId?: string): Promise<{ listing: ListingSummary; sellerView: boolean } | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.workflow_marketplace_listings)
    .select('id, seller_org_id, slug, title, tagline, category, tags, pricing_model, price_ngn_kobo, price_usd_cents, status, install_count, rating_avg, published_version_id, created_at, updated_at')
    .eq('slug', slug)
    .maybeSingle()
  if (error) throw error
  const row = data as (ListingSummary & { seller_org_id: string }) | null
  if (!row) return null
  const sellerView = Boolean(viewerOrgId) && row.seller_org_id === viewerOrgId
  // Buyers may only see published listings; the seller sees their own drafts.
  if (row.status !== 'published' && !sellerView) return null
  return { listing: row as ListingSummary, sellerView }
}

/** Strip the seller-only columns before a listing travels to a buyer. */
export function publicListingView(listing: ListingSummary): Record<string, unknown> {
  return {
    id: listing.id,
    slug: listing.slug,
    title: listing.title,
    tagline: listing.tagline,
    category: listing.category,
    tags: listing.tags,
    pricingModel: listing.pricing_model,
    priceNgnKobo: listing.price_ngn_kobo,
    priceUsdCents: listing.price_usd_cents,
    status: listing.status,
    installCount: listing.install_count,
    createdAt: listing.created_at,
    updatedAt: listing.updated_at,
  }
}

export type { MarketplaceBlocked }
