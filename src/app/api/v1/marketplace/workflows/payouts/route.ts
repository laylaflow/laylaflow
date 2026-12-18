import { createHandlers, ok, badRequest, forbidden, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { validateInput, RequestCreatorPayoutSchema } from '@/lib/validations'
import { readBoundedRequestJson } from '@/services/http-utils'
import { checkRateLimit } from '@/services/rate-limiter'
import { writeAuditLog } from '@/services/audit-log'

/** Minimum withdrawable balance per currency, in minor units. */
const PAYOUT_MINIMUMS: Record<'NGN' | 'USD', number> = { NGN: 10_000_00, USD: 5_000 }

/**
 * GET/POST /api/v1/marketplace/workflows/payouts — the seller's payout
 * batches. A payout REQUEST debits nothing by itself: the platform operator
 * settles it through Paystack/Transfers or Stripe Connect and marks it paid,
 * which is when the ledger debit is posted (post_creator_earnings_entry via
 * the settlement path). Requesting more than the available balance, or with
 * no destination for that currency, is refused.
 */
export const { GET, POST } = createHandlers({
  async GET(req, ctx) {
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const { data } = await supabaseAdmin
      .from(TABLES.creator_payouts)
      .select('id, currency, amount, provider, status, requested_at, paid_at, failure_reason')
      .eq('seller_org_id', ctx.orgId)
      .order('requested_at', { ascending: false })
      .limit(100)
    return ok({ payouts: data ?? [] })
  },

  async POST(req, ctx) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const limit = await checkRateLimit(`marketplace-payout:${ctx.orgId}`, 5, 60_000)
    if (!limit.allowed) return badRequest('Too many payout requests; try again in a minute')

    let body: unknown
    try {
      body = await readBoundedRequestJson(req, 8 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }
    const parsed = validateInput(RequestCreatorPayoutSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    const currency = parsed.data.currency

    // The balance is the ledger's word: signed amounts summed per currency.
    const { data: entries, error: balanceError } = await supabaseAdmin
      .from(TABLES.creator_earnings_ledger)
      .select('amount')
      .eq('seller_org_id', ctx.orgId)
      .eq('currency', currency)
    if (balanceError) return badRequest('Could not read the earnings ledger')
    const balance = (entries ?? []).reduce((sum, entry) => sum + Number((entry as { amount: number }).amount), 0)
    if (balance < PAYOUT_MINIMUMS[currency]) {
      return badRequest(`At least ${PAYOUT_MINIMUMS[currency] / 100} ${currency} in available earnings is required before a payout can be requested`)
    }

    const { data: account } = await supabaseAdmin
      .from(TABLES.creator_payout_accounts)
      .select('paystack_recipient_code, stripe_connect_account_id, verified')
      .eq('seller_org_id', ctx.orgId)
      .maybeSingle()
    const accountRow = account as { paystack_recipient_code: string | null; stripe_connect_account_id: string | null; verified: boolean } | null
    if (!accountRow?.verified) return forbidden('The platform has not verified a payout account for this organization yet')
    const provider = currency === 'NGN' ? 'paystack' : 'stripe'
    const destination = currency === 'NGN' ? accountRow.paystack_recipient_code : accountRow.stripe_connect_account_id
    if (!destination) return badRequest(`No ${provider} payout destination is on file for ${currency}`)

    // One payout request for the full available balance; the settlement flow
    // debits the ledger exactly once when the transfer completes.
    const { data: payout, error } = await supabaseAdmin
      .from(TABLES.creator_payouts)
      .insert({ seller_org_id: ctx.orgId, currency, amount: balance, provider, status: 'requested', requested_by: ctx.userId })
      .select('id, currency, amount, provider, status, requested_at')
      .single()
    if (error || !payout) {
      log.warn({ err: error }, 'Payout request insert failed')
      return badRequest('Could not record the payout request')
    }
    try {
      await writeAuditLog({
        orgId: ctx.orgId,
        userId: ctx.userId,
        action: 'creator_payout_requested',
        resourceType: 'creator_payout',
        resourceId: String((payout as { id: string }).id),
        metadata: { currency, amount: balance, provider },
      })
    } catch (auditError) {
      log.warn({ err: auditError }, 'Payout request audit write failed')
    }
    return ok({ payout })
  },
})
