import { createHandlers, badRequest, serverError, ok, forbidden } from '@/lib/api-handler'
import { createCheckoutSession, isStripeConfigured, resolveStripeCurrency } from '@/services/billing-stripe'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { NextResponse } from 'next/server'

/**
 * POST /api/v1/billing/stripe/initiate
 * Body: { plan: 'pro' | 'enterprise', currency?: 'USD' | 'EUR' | ... }
 * Returns the hosted Stripe Checkout URL. Prices per currency come from STRIPE_PRO_PRICES /
 * STRIPE_ENTERPRISE_PRICES; an unsupported currency falls back to STRIPE_DEFAULT_CURRENCY.
 */
const handlers = createHandlers({
  async POST(req, ctx) {
    if (ctx.role !== 'owner' && ctx.role !== 'admin') return forbidden('Only an owner or admin can change the plan. Ask one of them to upgrade.')
    if (!isStripeConfigured()) return NextResponse.json({ success: false, error: 'Card payments are not enabled yet' }, { status: 503 })
    let body: Record<string, unknown> = {}
    try { body = (await req.json()) as Record<string, unknown> } catch { body = {} }
    const plan = body.plan
    if (plan !== 'pro' && plan !== 'enterprise') return badRequest('plan must be "pro" or "enterprise"')
    const price = resolveStripeCurrency(plan, body.currency)
    if (!price) return serverError(`The ${plan} plan has no Stripe price configured`)

    const { data: profile, error: profileError } = await supabaseAdmin.from(TABLES.profiles).select('email').eq('id', ctx.userId).maybeSingle()
    if (profileError || !profile?.email) return serverError('Could not resolve the billing email')

    const reference = `fp_${ctx.orgId}_${plan}_stripe_${Date.now()}`
    const base = process.env.NEXT_PUBLIC_APP_URL ?? ''
    try {
      const session = await createCheckoutSession({
        orgId: ctx.orgId, plan, currency: price.currency, amount: price.amount, email: profile.email, reference,
        successUrl: `${base}/app?billing=return&ref=${encodeURIComponent(reference)}`,
        cancelUrl: `${base}/app?billing=cancelled`,
      })
      return ok({ link: session.url, reference, currency: price.currency })
    } catch (error) {
      return NextResponse.json({ success: false, error: error instanceof Error ? error.message : 'Stripe checkout failed' }, { status: 502 })
    }
  },
})

export const { POST } = handlers
