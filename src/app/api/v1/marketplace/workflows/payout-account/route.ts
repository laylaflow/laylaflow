import { createHandlers, ok, badRequest, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { validateInput, MarketplacePayoutAccountSchema } from '@/lib/validations'
import { readBoundedRequestJson } from '@/services/http-utils'

/**
 * GET/PUT /api/v1/marketplace/workflows/payout-account — the seller's payout
 * destinations. NGN payouts go to a Paystack Transfer Recipient (the
 * recipient code is created in Paystack for the seller's bank account);
 * USD payouts go to a Stripe Connect Express account. Secret material never
 * reaches this table: only provider-side identifiers are stored, and payouts
 * stay disabled until the platform marks the account verified.
 */
export const { GET, PUT } = createHandlers({
  async GET(req, ctx) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied
    const { data } = await supabaseAdmin
      .from(TABLES.creator_payout_accounts)
      .select('paystack_recipient_code, paystack_bank_name, stripe_connect_account_id, stripe_connect_status, verified, verified_at, updated_at')
      .eq('seller_org_id', ctx.orgId)
      .maybeSingle()
    log.debug({ orgId: ctx.orgId }, 'Payout account loaded')
    return ok({ account: data ?? null })
  },

  async PUT(req, ctx) {
    const log = requestLogger(req, ctx)
    const denied = requireOrgRole(ctx, ['owner', 'admin'])
    if (denied) return denied

    let body: unknown
    try {
      body = await readBoundedRequestJson(req, 8 * 1024)
    } catch {
      return badRequest('Invalid or oversized JSON body')
    }
    const parsed = validateInput(MarketplacePayoutAccountSchema, body)
    if ('error' in parsed) return badRequest(parsed.error)
    if (!parsed.data.paystackRecipientCode && !parsed.data.stripeConnectAccountId) {
      return badRequest('Add at least one payout destination (Paystack recipient code or Stripe Connect account)')
    }

    const { data: existing } = await supabaseAdmin
      .from(TABLES.creator_payout_accounts)
      .select('id, verified')
      .eq('seller_org_id', ctx.orgId)
      .maybeSingle()

    const patch = {
      seller_org_id: ctx.orgId,
      created_by: ctx.userId,
      updated_at: new Date().toISOString(),
      ...(parsed.data.paystackRecipientCode !== undefined ? { paystack_recipient_code: parsed.data.paystackRecipientCode } : {}),
      ...(parsed.data.paystackBankName !== undefined ? { paystack_bank_name: parsed.data.paystackBankName } : {}),
      ...(parsed.data.stripeConnectAccountId !== undefined
        ? { stripe_connect_account_id: parsed.data.stripeConnectAccountId, stripe_connect_status: 'pending' as const }
        : {}),
      // Changing a destination clears platform verification: the operator must
      // re-verify the new account before the first payout moves.
      ...(existing?.verified ? { verified: false, verified_at: null } : {}),
    }
    const { data, error } = await supabaseAdmin
      .from(TABLES.creator_payout_accounts)
      .upsert(patch, { onConflict: 'seller_org_id' })
      .select('paystack_recipient_code, paystack_bank_name, stripe_connect_account_id, stripe_connect_status, verified, updated_at')
      .single()
    if (error) {
      log.warn({ err: error }, 'Payout account update failed')
      return badRequest('Could not save the payout account')
    }
    return ok({ account: data })
  },
})
