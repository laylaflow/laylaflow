import { createHandlers, badRequest, serverError, ok, forbidden } from '@/lib/api-handler'
import { initializePayment } from '@/services/billing-flutterwave'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { NextResponse } from 'next/server'

/**
 * POST /api/v1/billing/flutterwave/initiate
 *
 * Initiates a Flutterwave Standard payment for upgrading an org's plan.
 * Returns the hosted payment link (card, mobile money, M-Pesa, USSD, bank
 * transfer — whatever Flutterwave offers for the org's country).
 *
 * Strictly additive: a new route, mirroring the Paystack initiate route.
 *
 * Body: { plan: 'pro' | 'enterprise' }
 *
 * Plan amounts are configured in the environment, in MAJOR units of KES:
 *   FLUTTERWAVE_PRO_AMOUNT=2600
 *   FLUTTERWAVE_ENTERPRISE_AMOUNT=20000
 */

const PLAN_AMOUNTS: Record<string, { amountEnv: string; amountFallback: number }> = {
  pro: { amountEnv: 'FLUTTERWAVE_PRO_AMOUNT', amountFallback: 0 },
  enterprise: { amountEnv: 'FLUTTERWAVE_ENTERPRISE_AMOUNT', amountFallback: 0 },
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
    const amountRaw = Number(process.env[config.amountEnv])
    if (!Number.isFinite(amountRaw) || amountRaw <= 0) {
      return serverError(`${plan} plan is not configured. Set ${config.amountEnv}.`)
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

    const txRef = `fp_${ctx.orgId}_${plan}_flw_${Date.now()}`
    const redirectUrl = `${process.env.NEXT_PUBLIC_APP_URL ?? ''}/app?billing=return&ref=${encodeURIComponent(txRef)}`

    try {
      const result = await initializePayment({
        txRef,
        amount: amountRaw,
        currency: 'KES',
        email: profile.email,
        redirectUrl,
        meta: { org_id: ctx.orgId, plan },
      })

      if (result.status !== 'success' || !result.data?.link) {
        return serverError(result.message || 'Flutterwave initialization failed')
      }

      return ok({ link: result.data.link, reference: txRef })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Flutterwave initialization failed'
      return NextResponse.json({ success: false, error: message }, { status: 502 })
    }
  },
})

export const { POST } = handlers
