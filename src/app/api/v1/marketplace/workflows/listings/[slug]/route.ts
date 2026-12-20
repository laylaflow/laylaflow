import { createHandlers, ok, notFound } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { loadListingBySlug } from '@/services/marketplace-listings'

/**
 * GET /api/v1/marketplace/workflows/listings/[slug] — one listing with its
 * published version's setup requirements. The seller also sees their drafts
 * and every version; buyers only see published listings and the published
 * version's requirements (never the definition itself).
 */
export const { GET } = createHandlers({
  async GET(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const loaded = await loadListingBySlug(params.slug, ctx.orgId)
    if (!loaded) return notFound('Listing not found')
    const { listing, sellerView } = loaded

    const { data: versions } = await supabaseAdmin
      .from(TABLES.marketplace_listing_versions)
      .select(sellerView
        ? 'id, version_number, changelog, checksum_sha256, review_status, review_notes, published_at, required_integrations, required_variables, required_data_stores, created_at'
        : 'id, version_number, changelog, required_integrations, required_variables, required_data_stores, published_at')
      .eq('listing_id', listing.id)
      .order('version_number', { ascending: false })
      .limit(50)
    const allVersions = (versions ?? []) as unknown as Record<string, unknown>[]
    const visibleVersions = sellerView ? allVersions : allVersions.filter(v => v.published_at)

    log.debug({ slug: params.slug, sellerView }, 'Marketplace listing loaded')
    return ok({ listing, versions: visibleVersions })
  },
})
