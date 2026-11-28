import { createHandlers, badRequest, serverError, ok, forbidden } from '@/lib/api-handler'
import { initializeTransaction, PAYSTACK_PLAN_AMOUNTS, PAYSTACK_CURRENCY } from '@/services/billing-paystack'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { sanitizeErrorMessage } from '@/lib/redaction'
import { NextResponse } from 'next/server'

/**
 * POST /api/v1/billing/paystack/initiate
 *
 * Initiates a Paystack transaction for upgrading an org's plan.
 * Returns the Paystack authorization URL the frontend should redirect
 * to (or open in the Paystack inline modal).
 *
 * Strictly additive: a new route. No existing route is modified.
 *
 * Body:
 *   { plan: 'pro' | 'enterprise' }
 *
 * The plan codes are configured in the environment:
 *   PAYSTACK_PRO_PLAN_CODE=PLN_xxx
 *   PAYSTACK_ENTERPRISE_PLAN_CODE=PLN_xxx
 *
 * Amounts (in smallest currency unit):
 *   pro: $20/month = 2000 cents
 *   enterprise: $200/month = 20000 cents
 */

const PLAN_AMOUNTS: Record<string, { amount: number; planCode: string }> = {
  pro: { amount: PAYSTACK_PLAN_AMOUNTS.pro, planCode: process.env.PAYSTACK_PRO_PLAN_CODE ?? '' },
  enterprise: { amount: PAYSTACK_PLAN_AMOUNTS.enterprise, planCode: process.env.PAYSTACK_ENTERPRISE_PLAN_CODE ?? '' },
}

const handlers = createHandlers({
  async POST(req, ctx) {
    if (ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Only an owner or admin can change the plan. Ask one of them to upgrade.')
    let body: unknown = {}
    try { body = await req.json() } catch { body = {} }
    const plan = typeof (body as Record<string, unknown>).plan === 'string'
      ? (body as Record<string, unknown>).plan as string
      : ''

    if (plan !== 'pro' && plan !== 'enterprise') {
      return badRequest('plan must be "pro" or "enterprise"')
    }

    const config = PLAN_AMOUNTS[plan]
    if (!config.planCode) {
      return serverError(`${plan} plan is not configured. Set PAYSTACK_${plan.toUpperCase()}_PLAN_CODE.`)
    }

    // Fetch the user's email from the profile.
    const { data: profile, error: profileError } = await supabaseAdmin
      .from(TABLES.profiles)
      .select('email')
      .eq('id', ctx.userId)
      .maybeSingle()

    if (profileError || !profile?.email) {
      return serverError('Could not resolve the billing email')
    }

    const reference = `fp_${ctx.orgId}_${plan}_${Date.now()}`
    const callbackUrl = `${process.env.NEXT_PUBLIC_APP_URL ?? ''}/app?billing=return&ref=${encodeURIComponent(reference)}`

    try {
      const result = await initializeTransaction({
        amount: config.amount,
        email: profile.email,
        reference,
        currency: PAYSTACK_CURRENCY,
        plan: config.planCode,
        metadata: { org_id: ctx.orgId, plan },
        callbackUrl,
      })

      if (!result.status) {
        // Sanitize: upstream Paystack/transport error text may carry URLs and
        // account hints and must not reach the browser verbatim.
        return serverError(sanitizeErrorMessage(result.message) || 'Paystack initialization failed')
      }

      return ok({ authorizationUrl: result.data.authorization_url, reference })
    } catch (error) {
      const message = error instanceof Error ? sanitizeErrorMessage(error.message) : 'Paystack initialization failed'
      return NextResponse.json({ success: false, error: message }, { status: 502 })
    }
  },
})

export const { POST } = handlers
