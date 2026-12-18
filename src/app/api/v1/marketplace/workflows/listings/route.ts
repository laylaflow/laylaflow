import { createHandlers, ok, badRequest, forbidden, serverError, requireOrgRole } from '@/lib/api-handler'
import type { NextRequest } from 'next/server'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { validateInput, CreateMarketplaceListingSchema } from '@/lib/validations'
import { readBoundedRequestJson } from '@/services/http-utils'
import { checkRateLimit } from '@/services/rate-limiter'
import { createMarketplaceListing, publicListingView } from '@/services/marketplace-listings'
import { sanitizeMarketplaceSearchTerm } from '@/services/marketplace-trust'
import { parsePagination, paginatedResponse } from '@/lib/api-handler'

/**
 * GET /api/v1/marketplace/workflows/listings — the storefront catalog.
 * Published workflow listings only, with search, category and pricing
 * filters plus standard pagination.
 */
export const { GET, POST } = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const url = new URL(req.url)
    const { page, pageSize } = parsePagination(req)
    const search = sanitizeMarketplaceSearchTerm(url.searchParams.get('search'))
    const category = sanitizeMarketplaceSearchTerm(url.searchParams.get('category'))
    const pricing = url.searchParams.get('pricing') === 'paid' ? 'paid' : url.searchParams.get('pricing') === 'free' ? 'free' : ''

    let query = supabaseAdmin
      .from(TABLES.workflow_marketplace_listings)
      .select('id, slug, title, tagline, category, tags, pricing_model, price_ngn_kobo, price_usd_cents, status, install_count, created_at, updated_at', { count: 'exact' })
      .eq('status', 'published')
    if (search) query = query.or(`title.ilike.%${search}%,tagline.ilike.%${search}%`)
    if (category) query = query.eq('category', category)
    if (pricing === 'free') query = query.eq('pricing_model', 'free')
    if (pricing === 'paid') query = query.eq('pricing_model', 'one_time')
    const { data, error, count } = await query
      .order('install_count', { ascending: false })
      .range((page - 1) * pageSize, page * pageSize - 1)
    if (error) {
      log.error({ err: error }, 'Marketplace browse failed')
      return serverError('Could not load the marketplace catalog')
    }
    const response = paginatedResponse((data ?? []) as unknown[], page, pageSize, count ?? 0)
    return ok(response)
  },

  /** POST — publish a workflow to the marketplace (seller owner/admin). */
  async POST(req: NextRequest, ctx, _params) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const limit = await checkRateLimit(`marketplace-publish:${ctx.orgId}`, 10, 60_000)
    if (!limit.allowed) return badRequest('Too many publish attempts; try again in a minute')

    let body: unknown
    try {
      body = await readBoundedRequestJson(req, 256 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }
    const parsed = validateInput(CreateMarketplaceListingSchema, body)
    if ('error' in parsed) {
      log.warn({ issues: parsed.issues }, 'Marketplace listing creation failed validation')
      return badRequest(parsed.error)
    }
    const result = await createMarketplaceListing({
      sellerOrgId: ctx.orgId,
      userId: ctx.userId,
      sourceWorkflowId: parsed.data.sourceWorkflowId,
      slug: parsed.data.slug,
      title: parsed.data.title,
      tagline: parsed.data.tagline,
      descriptionMd: parsed.data.descriptionMd,
      category: parsed.data.category,
      tags: parsed.data.tags,
      pricingModel: parsed.data.pricingModel,
      priceNgnKobo: parsed.data.priceNgnKobo,
      priceUsdCents: parsed.data.priceUsdCents,
    })
    if (!result.ok) {
      if (result.status === 403) return forbidden(result.message)
      return badRequest(result.message)
    }
    return ok({
      listing: publicListingView(result.listing),
      versionId: result.versionId,
      // The seller sees what was stripped, so the next release is cleaner.
      sanitizerCleared: result.sanitized.cleared,
      requiredIntegrations: result.sanitized.required_integrations,
      requiredVariables: result.sanitized.required_variables,
      requiredDataStores: result.sanitized.required_data_stores,
    })
  },
})
