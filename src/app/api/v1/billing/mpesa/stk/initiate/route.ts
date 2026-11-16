import { createHandlers, badRequest, serverError, ok, forbidden } from '@/lib/api-handler'
import logger from '@/lib/logger'
import { initiateStkPush, normalizeKenyanPhone } from '@/services/billing-mpesa'
import { supabaseAdmin } from '@/lib/db'
import { NextResponse } from 'next/server'

/**
 * POST /api/v1/billing/mpesa/stk/initiate
 *
 * Triggers an M-Pesa STK push (Lipa na M-Pesa Online) to the given phone
 * number for upgrading an org's plan. The customer confirms on their phone;
 * Daraja posts the outcome to the callback route, which verifies server-side
 * and grants the plan.
 *
 * Strictly additive: a new route, mirroring the Paystack initiate route.
 *
 * Body: { plan: 'pro' | 'enterprise', phone: '07XXXXXXXX' | '2547XXXXXXXX' | ... }
 *
 * Env:
 *   MPESA_PRO_AMOUNT=2600            (KES, major units)
 *   MPESA_ENTERPRISE_AMOUNT=20000
 *   MPESA_SHORTCODE=174379           (Paybill/till)
 *   MPESA_PASSKEY=...                (Daraja Lipa na M-Pesa passkey)
 *   MPESA_CONSUMER_KEY=... / MPESA_CONSUMER_SECRET=...
 *   MPESA_BASE_URL=...               (optional; defaults to production)
 */

const PLAN_AMOUNT_ENV: Record<string, string> = {
  pro: 'MPESA_PRO_AMOUNT',
  enterprise: 'MPESA_ENTERPRISE_AMOUNT',
}

const handlers = createHandlers({
  async POST(req, ctx) {
    if (ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Only an owner or admin can change the plan. Ask one of them to upgrade.')
    let body: unknown = {}
    try { body = await req.json() } catch { body = {} }
    const bodyObj = body as Record<string, unknown>
    const plan = typeof bodyObj.plan === 'string' ? bodyObj.plan : ''
    const phoneRaw = typeof bodyObj.phone === 'string' ? bodyObj.phone : ''

    if (plan !== 'pro' && plan !== 'enterprise') {
      return badRequest('plan must be "pro" or "enterprise"')
    }

    const phone = normalizeKenyanPhone(phoneRaw)
    if (!phone) {
      return badRequest('phone must be a Kenyan number (07xx/01xx/2547xx/2541xx)')
    }

    const amountEnv = PLAN_AMOUNT_ENV[plan]
    const amountRaw = Number(process.env[amountEnv])
    if (!Number.isFinite(amountRaw) || amountRaw <= 0) {
      return serverError(`${plan} plan is not configured. Set ${amountEnv}.`)
    }
    const amount = Math.round(amountRaw)

    try {
      const callbackUrl = `${process.env.NEXT_PUBLIC_APP_URL ?? ''}/api/v1/billing/mpesa/callback`
      const push = await initiateStkPush({
        amount,
        phone,
        accountReference: `FlowPilot ${plan}`,
        transactionDesc: `FlowPilot ${plan} plan (${ctx.orgId.slice(0, 8)})`,
        callbackUrl,
      })

      // Record the issued push: the callback route will only honor a
      // CheckoutRequestID that exists in this org-bound ledger.
      const { error } = await supabaseAdmin
        .from('mpesa_stk_requests')
        .insert({
          org_id: ctx.orgId,
          checkout_request_id: push.CheckoutRequestID,
          merchant_request_id: push.MerchantRequestID,
          phone,
          plan,
          amount,
          currency: 'KES',
          status: 'pending',
        })
      if (error) {
        logger.error({ err: error }, 'M-Pesa initiate: could not record the STK request')
        return NextResponse.json({ success: false, error: 'Could not record the payment request' }, { status: 500 })
      }

      return ok({
        checkoutRequestId: push.CheckoutRequestID,
        merchantRequestId: push.MerchantRequestID,
        customerMessage: push.CustomerMessage,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'M-Pesa STK push failed'
      return NextResponse.json({ success: false, error: message }, { status: 502 })
    }
  },
})

export const { POST } = handlers
