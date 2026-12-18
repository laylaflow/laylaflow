import { createHandlers, ok, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { parsePagination, paginatedResponse } from '@/lib/api-handler'

/**
 * GET /api/v1/marketplace/workflows/studio — the creator studio dashboard:
 * the seller's listings, recent sales, and the NGN/USD earnings balances
 * (ledger credits minus clawbacks minus payouts, computed from the
 * append-only creator earnings ledger).
 */
export const { GET } = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const { page, pageSize } = parsePagination(req)

    const [listings, sales, balances, payouts] = await Promise.all([
      supabaseAdmin
        .from(TABLES.workflow_marketplace_listings)
        .select('id, slug, title, tagline, category, tags, pricing_model, price_ngn_kobo, price_usd_cents, status, install_count, published_version_id, created_at, updated_at', { count: 'exact' })
        .eq('seller_org_id', ctx.orgId)
        .order('updated_at', { ascending: false })
        .range((page - 1) * pageSize, page * pageSize - 1),
      supabaseAdmin
        .from(TABLES.marketplace_purchases)
        .select('id, listing_id, buyer_org_id, payment_provider, gross_amount, platform_fee_amount, creator_net_amount, currency, status, completed_at, created_at, workflow_marketplace_listings!inner(slug, title)')
        .eq('seller_org_id', ctx.orgId)
        .order('created_at', { ascending: false })
        .limit(100),
      supabaseAdmin
        .from(TABLES.creator_earnings_ledger)
        .select('currency, amount')
        .eq('seller_org_id', ctx.orgId),
      supabaseAdmin
        .from(TABLES.creator_payouts)
        .select('id, currency, amount, provider, status, requested_at, paid_at')
        .eq('seller_org_id', ctx.orgId)
        .order('requested_at', { ascending: false })
        .limit(50),
    ])

    if (listings.error) log.error({ err: listings.error }, 'Studio listings query failed')
    if (sales.error) log.error({ err: sales.error }, 'Studio sales query failed')
    if (balances.error) log.error({ err: balances.error }, 'Studio balances query failed')

    // Balances per currency: sales credit, clawbacks and payouts debit (the
    // ledger amounts are already signed).
    const balanceByCurrency: Record<string, number> = { NGN: 0, USD: 0 }
    for (const entry of (balances.data ?? []) as Array<{ currency: string; amount: number }>) {
      if (entry.currency === 'NGN' || entry.currency === 'USD') balanceByCurrency[entry.currency] += Number(entry.amount)
    }

    return ok({
      listings: paginatedResponse((listings.data ?? []) as unknown[], page, pageSize, listings.count ?? 0),
      recentSales: (sales.data ?? []) as unknown[],
      balances: { ngn: balanceByCurrency.NGN, usd: balanceByCurrency.USD },
      payouts: (payouts.data ?? []) as unknown[],
    })
  },
})
