import { NextResponse } from 'next/server'
import { restorePlanPausedWorkflows } from '@/lib/plan-limits'
import { verifyStripeSignature, isCheckoutPaidEvent, retrieveCheckoutSession, assessStripeSession, type StripeWebhookEvent } from '@/services/billing-stripe'
import { readRawBodyWithLimit } from '@/services/http-utils'
import { acquireWebhookReplayGuard, releaseWebhookReplayRecord } from '@/services/webhook-replay-guard'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { recordBillingPayment } from '@/services/billing-ledger'
import { applyRefundEvent, linkPaymentRef, parseStripeChargeRefunded, realRefundDeps } from '@/services/billing-refunds'
import { fulfillMarketplaceStripeSession, revokeMarketplaceByProviderRefs } from '@/services/marketplace-fulfillment'

/**
 * POST /api/v1/billing/stripe/webhook
 *
 * Public ingress for Stripe events, protected by the Stripe-Signature HMAC (5 minute tolerance) and the
 * sha256 replay guard (migration 0237). A plan is granted only from Stripe's own record of the Checkout
 * Session, re-read here, never from the webhook body. A provider or database failure answers 500 so Stripe
 * retries (the replay record is released); a payment that does not qualify is final and answered 200.
 */
const MAX_BODY_BYTES = 256 * 1024
const EVENTS_TABLE = 'stripe_webhook_events'

export async function POST(req: Request) {
  let rawBody: string
  try { rawBody = await readRawBodyWithLimit(req, MAX_BODY_BYTES) } catch {
    return NextResponse.json({ success: false, error: 'Payload too large' }, { status: 413 })
  }
  if (!verifyStripeSignature(rawBody, req.headers.get('stripe-signature'))) {
    logger.warn('Stripe webhook: invalid signature')
    return NextResponse.json({ success: false, error: 'Invalid signature' }, { status: 401 })
  }
  const guard = await acquireWebhookReplayGuard(rawBody, { provider: 'Stripe webhook', eventsTable: EVENTS_TABLE })
  if (guard.status !== 'acquired') return guard.response
  const eventHash = guard.eventHash

  let event: StripeWebhookEvent
  try { event = JSON.parse(rawBody) as StripeWebhookEvent } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON' }, { status: 400 })
  }
  if (event.type === 'charge.refunded') {
    // A refund becomes a credit note. A database failure answers 500 so Stripe retries; anything else is final.
    try {
      const parsed = parseStripeChargeRefunded(event)
      if (!parsed) { logger.warn({ eventId: event.id }, 'Stripe webhook: charge.refunded without a charge; ignored'); return NextResponse.json({ success: true }) }
      if (parsed.problems.length) logger.warn({ eventId: event.id, problems: parsed.problems }, 'Stripe webhook: refund event had problems')
      // A marketplace purchase refund revokes the license and claws the
      // creator's earnings back; it never becomes a plan credit note. No
      // purchase match falls through to the plan refund flow below.
      try {
        const marketplace = await revokeMarketplaceByProviderRefs('stripe', parsed.lookupRefs)
        if (marketplace.handled) {
          return NextResponse.json({ success: true, marketplaceRevoked: marketplace.revoked === true })
        }
      } catch (marketplaceError) {
        logger.error({ err: marketplaceError, eventId: event.id }, 'Stripe webhook: marketplace refund handler error')
        await releaseWebhookReplayRecord(EVENTS_TABLE, eventHash, 'Stripe webhook')
        return NextResponse.json({ success: false, error: 'Handler error' }, { status: 500 })
      }
      const outcomes = await applyRefundEvent(parsed, realRefundDeps)
      for (const o of outcomes) {
        if (o.result === 'skipped' && o.skip !== 'nothing_new') logger.error({ eventId: event.id, refundRef: o.refundRef, skip: o.skip, detail: o.detail }, 'Stripe webhook: refund did not become a credit note; issue it by hand if needed')
      }
      return NextResponse.json({ success: true, creditNotes: outcomes.filter(o => o.result === 'recorded').length })
    } catch (error) {
      logger.error({ error, type: event.type }, 'Stripe webhook: refund handler error')
      await releaseWebhookReplayRecord(EVENTS_TABLE, eventHash, 'Stripe webhook')
      return NextResponse.json({ success: false, error: 'Handler error' }, { status: 500 })
    }
  }
  if (!isCheckoutPaidEvent(event)) return NextResponse.json({ success: true })

  const sessionId = event.data?.object?.id
  if (typeof sessionId !== 'string' || !sessionId) {
    logger.warn({ type: event.type }, 'Stripe webhook: paid event without a session id; not granting')
    return NextResponse.json({ success: true, granted: false })
  }
  try {
    const session = await retrieveCheckoutSession(sessionId)
    // A marketplace purchase session is fulfilled by the marketplace rules
    // (price == listing price, license + creator split). The plan grant below
    // never sees it.
    if (typeof session.metadata?.type === 'string' && session.metadata.type === 'marketplace_purchase') {
      const outcome = await fulfillMarketplaceStripeSession(session)
      if (!outcome.handled) return NextResponse.json({ success: true, granted: false, reason: outcome.reason })
      return NextResponse.json({ success: true, granted: outcome.granted === true })
    }
    const assessment = assessStripeSession(session, sessionId)
    if (!assessment.ok) {
      logger.error({ sessionId, reason: assessment.reason }, 'Stripe webhook: payment did not qualify for a plan; not granting')
      return NextResponse.json({ success: true, granted: false })
    }
    const { data, error } = await supabaseAdmin
      .from(TABLES.organizations)
      .update({ plan: assessment.plan, subscription_status: 'active', current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() })
      .eq('id', assessment.orgId)
      .select('id')
      .maybeSingle()
    if (error) throw error
    if (!data) throw new Error('Stripe payment organization does not exist')
    await restorePlanPausedWorkflows(assessment.orgId, assessment.plan)
    // A failed receipt answers 500 so Stripe retries; recording is once per session, so a retry never doubles it.
    const payment = await recordBillingPayment({ orgId: assessment.orgId, provider: 'stripe', providerRef: sessionId, plan: assessment.plan, currency: String(session.currency), amountMinor: Number(session.amount_total) })
    // Save the payment intent so a later refund event can be matched to this receipt. A failure answers 500 and the retry saves it.
    const intent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
    if (intent) await linkPaymentRef(payment.id, 'stripe', intent)
  } catch (error) {
    logger.error({ error, type: event.type }, 'Stripe webhook: handler error')
    await releaseWebhookReplayRecord(EVENTS_TABLE, eventHash, 'Stripe webhook')
    return NextResponse.json({ success: false, error: 'Handler error' }, { status: 500 })
  }
  return NextResponse.json({ success: true })
}
