import { createHandlers, ok, badRequest, serverError, notFound } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { validateInput, MarketplaceCheckoutSchema } from '@/lib/validations'
import { readBoundedRequestJson } from '@/services/http-utils'
import { checkRateLimit } from '@/services/rate-limiter'
import { startMarketplaceCheckout } from '@/services/marketplace-fulfillment'
import { loadListingBySlug } from '@/services/marketplace-listings'

/**
 * POST /api/v1/marketplace/workflows/listings/[slug]/checkout
 *
 * Buy a listing. A free listing grants the license immediately (idempotent —
 * the same buyer gets the same license back). A paid listing initializes a
 * Paystack (NGN) or Stripe (USD) session and returns the hosted checkout URL;
 * the license is granted only by the provider's verified webhook.
 */
export const { POST } = createHandlers({
  async POST(req, ctx, params) {
    const log = requestLogger(req, ctx)
    const limit = await checkRateLimit(`marketplace-checkout:${ctx.orgId}`, 12, 60_000)
    if (!limit.allowed) return badRequest('Too many checkout attempts; try again in a minute')

    let body: Record<string, unknown> = {}
    try {
      body = await readBoundedRequestJson<Record<string, unknown>>(req, 16 * 1024) ?? {}
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }
    const parsed = validateInput(MarketplaceCheckoutSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)

    const loaded = await loadListingBySlug(params.slug, ctx.orgId)
    if (!loaded) return notFound('Listing not found')
    const { listing } = loaded
    if (listing.status !== 'published') return badRequest('This listing is not available right now')
    if (listing.pricing_model === 'free') {
      // The free path needs no currency; the paid path refuses a missing price below.
    }

    const { data: version } = await supabaseAdmin
      .from(TABLES.workflow_marketplace_listings)
      .select('published_version_id')
      .eq('id', listing.id)
      .maybeSingle()
    const versionId = (version as { published_version_id: string | null } | null)?.published_version_id
    if (!versionId) return badRequest('This listing has no published version yet')

    try {
      const outcome = await startMarketplaceCheckout({
        listing: {
          id: listing.id,
          seller_org_id: String(listing.seller_org_id ?? ''),
          slug: listing.slug,
          title: listing.title,
          pricing_model: listing.pricing_model,
          price_ngn_kobo: listing.price_ngn_kobo,
          price_usd_cents: listing.price_usd_cents,
          platform_fee_bps: 1500,
          status: listing.status,
          published_version_id: versionId,
        },
        versionId,
        buyerOrgId: ctx.orgId,
        buyerUserId: ctx.userId,
        buyerEmail: ctx.email,
        currency: parsed.data.currency,
        appUrl: process.env.NEXT_PUBLIC_APP_URL ?? new URL(req.url).origin,
      })
      if (outcome.kind === 'granted') return ok({ granted: true, purchaseId: outcome.purchaseId, installReady: true })
      if (outcome.kind === 'already_licensed') return ok({ granted: true, purchaseId: outcome.purchaseId, installReady: true, alreadyLicensed: true })
      if (outcome.kind === 'paystack') return ok({ granted: false, provider: 'paystack', checkoutUrl: outcome.authorizationUrl, reference: outcome.reference })
      return ok({ granted: false, provider: 'stripe', checkoutUrl: outcome.checkoutUrl, reference: outcome.reference })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log.warn({ err: message, slug: params.slug }, 'Marketplace checkout failed')
      if (message.includes('not set') || message.includes('LISTING_NOT_PUBLISHED') || message.includes('VERSION_NOT_PUBLISHED') || message.includes('NO_PRICE_IN_CURRENCY')) {
        return badRequest('This listing cannot be checked out in the requested currency right now')
      }
      return serverError('Could not start the checkout; please try again')
    }
  },
})
