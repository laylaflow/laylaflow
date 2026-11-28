import { createHandlers, badRequest, notFound, ok } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'

/**
 * GET /api/v1/billing/mpesa/status?checkoutRequestId=...
 *
 * Polling endpoint for the upgrade UI: returns the ledger status of an
 * org-issued STK push (pending / succeeded / failed). Org-scoped — a
 * checkout request from another organization reads as not found.
 */

const handlers = createHandlers({
  async GET(req, ctx) {
    const checkoutRequestId = new URL(req.url).searchParams.get('checkoutRequestId') ?? ''
    if (!checkoutRequestId) return badRequest('checkoutRequestId is required')

    const { data, error } = await supabaseAdmin
      .from('mpesa_stk_requests')
      .select('checkout_request_id, status, plan, amount, currency, phone, created_at, updated_at')
      .eq('checkout_request_id', checkoutRequestId)
      .eq('org_id', ctx.orgId)
      .maybeSingle()

    if (error || !data) return notFound('No such payment request in this organization')

    return ok({
      checkoutRequestId: data.checkout_request_id,
      status: data.status,
      plan: data.plan,
      amount: data.amount,
      currency: data.currency,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    })
  },
})

export const { GET } = handlers
