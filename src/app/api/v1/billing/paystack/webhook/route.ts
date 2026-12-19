import { NextRequest, NextResponse } from 'next/server'
import { restorePlanPausedWorkflows } from '@/lib/plan-limits'
import { verifyWebhookSignature, verifyTransaction, assessPaystackPayment, PAYSTACK_CURRENCY, type PaystackWebhookEvent } from '@/services/billing-paystack'
import { readRawBodyWithLimit } from '@/services/http-utils'
import { acquireWebhookReplayGuard, releaseWebhookReplayRecord } from '@/services/webhook-replay-guard'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { recordBillingPayment } from '@/services/billing-ledger'
import { applyRefundEvent, parsePaystackRefundProcessed, realRefundDeps } from '@/services/billing-refunds'
import { fulfillMarketplacePaystack, revokeMarketplaceByProviderRefs } from '@/services/marketplace-fulfillment'

/**
 * POST /api/v1/billing/paystack/webhook
 *
 * Receives Paystack webhook events. This route is intentionally
 * unauthenticated (it's the public ingress for Paystack), but the
 * Paystack signature is verified server-side via HMAC-SHA512 —
 * same pattern as the existing webhook ingress at
 * src/app/api/webhooks/route.ts.
 *
 * Strictly additive: a new route. No existing route is modified.
 *
 * Handled events:
 *   charge.success              — one-time or first subscription charge
 *   subscription.create         — new recurring subscription created
 *   subscription.disable        — subscription cancelled
 *   subscription.expiring        — subscription about to expire
 *   invoice.payment_failed      — renewal charge failed
 *
 * The handler updates the org's subscription_status + plan_code +
 * current_period_end columns (added by migration 0083).
 *
 * Replay protection (migration 0100): after the signature is verified, the sha256
 * of the raw body is recorded in public.paystack_webhook_events (service-role only).
 * A delivery whose hash is already recorded — a Paystack retry or a replay of a
 * captured, validly signed request — is answered 200 without processing again.
 * If the event cannot be recorded the request fails 500 (fail closed): an event we
 * could not record must not be processed, or a replay could not be detected.
 */

const MAX_BODY_BYTES = 256 * 1024

// Created by supabase/migrations/0100_paystack_webhook_replay_guard.sql (service-role
// only: RLS enabled, no policies, anon/authenticated revoked). Not in TABLES because
// src/lib/db.ts is shared with the browser client, which must never see this table.
const PAYSTACK_WEBHOOK_EVENTS_TABLE = 'paystack_webhook_events'

export async function POST(req: NextRequest) {
  let rawBody: string
  try {
    rawBody = await readRawBodyWithLimit(req, MAX_BODY_BYTES)
  } catch {
    return NextResponse.json({ success: false, error: 'Payload too large' }, { status: 413 })
  }

  const signature = req.headers.get('x-paystack-signature')
  if (!verifyWebhookSignature(rawBody, signature)) {
    logger.warn({ hasSignature: !!signature }, 'Paystack webhook: invalid signature')
    return NextResponse.json({ success: false, error: 'Invalid signature' }, { status: 401 })
  }

  // ── Replay guard: record the delivery hash, refuse to process it twice ──
  // The same raw body (a retry or a replay of a captured, validly signed request)
  // produces the same hash, so at-most-once processing is guaranteed.
  const guard = await acquireWebhookReplayGuard(rawBody, {
    provider: 'Paystack webhook',
    eventsTable: PAYSTACK_WEBHOOK_EVENTS_TABLE,
  })
  if (guard.status !== 'acquired') return guard.response
  const eventHash = guard.eventHash

  let payload: { event: string; data: PaystackWebhookEvent['data'] }
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON' }, { status: 400 })
  }

  // A refund event carries no metadata of ours, so it is handled before the org_id check below. A database
  // failure answers 500 so Paystack retries; anything else is final.
  if (payload.event === 'refund.processed') {
    try {
      const parsed = parsePaystackRefundProcessed(payload)
      if (!parsed) { logger.warn('Paystack webhook: refund.processed without a transaction reference; ignored'); return NextResponse.json({ success: true }) }
      if (parsed.problems.length) logger.warn({ problems: parsed.problems }, 'Paystack webhook: refund event had problems')
      // A marketplace purchase refund revokes the license and claws the
      // creator's earnings back through the ledger; it never becomes a plan
      // credit note. No purchase match falls through to the plan flow below.
      try {
        const marketplace = await revokeMarketplaceByProviderRefs('paystack', parsed.lookupRefs)
        if (marketplace.handled) {
          return NextResponse.json({ success: true, marketplaceRevoked: marketplace.revoked === true })
        }
      } catch (marketplaceError) {
        logger.error({ err: marketplaceError }, 'Paystack webhook: marketplace refund handler error')
        await releaseWebhookReplayRecord(PAYSTACK_WEBHOOK_EVENTS_TABLE, eventHash, 'Paystack webhook')
        return NextResponse.json({ success: false, error: 'Handler error' }, { status: 500 })
      }
      const outcomes = await applyRefundEvent(parsed, realRefundDeps)
      for (const o of outcomes) {
        if (o.result === 'skipped' && o.skip !== 'nothing_new') logger.error({ refundRef: o.refundRef, skip: o.skip, detail: o.detail }, 'Paystack webhook: refund did not become a credit note; issue it by hand if needed')
      }
      return NextResponse.json({ success: true, creditNotes: outcomes.filter(o => o.result === 'recorded').length })
    } catch (error) {
      logger.error({ error }, 'Paystack webhook: refund handler error')
      await releaseWebhookReplayRecord(PAYSTACK_WEBHOOK_EVENTS_TABLE, eventHash, 'Paystack webhook')
      return NextResponse.json({ success: false, error: 'Handler error' }, { status: 500 })
    }
  }

  // A marketplace purchase names no org_id in metadata (the buyer org travels
  // in the verified transaction's marketplace metadata), so route those
  // deliveries to the marketplace fulfillment before the org_id check and the
  // plan-grant logic. Fulfillment re-reads the payment from Paystack and does
  // not depend on org_id.
  if (payload.event === 'charge.success' &&
      (payload.data as unknown as { metadata?: { type?: string } } | undefined)?.metadata?.type === 'marketplace_purchase') {
    try {
      const outcome = await fulfillMarketplacePaystack(payload as unknown as PaystackWebhookEvent)
      if (!outcome.handled) return NextResponse.json({ success: true, granted: false, reason: outcome.reason })
      return NextResponse.json({ success: true, granted: outcome.granted === true })
    } catch (error) {
      logger.error({ err: error }, 'Paystack webhook: marketplace fulfillment error')
      await releaseWebhookReplayRecord(PAYSTACK_WEBHOOK_EVENTS_TABLE, eventHash, 'Paystack webhook')
      return NextResponse.json({ success: false, error: 'Handler error' }, { status: 500 })
    }
  }

  // The org_id from the metadata. Paystack includes the
  // metadata we set during initializeTransaction in the webhook payload.
  // We also check the customer email as a fallback.
  const orgId = (payload.data as Record<string, unknown> & { metadata?: { org_id?: string } }).metadata?.org_id
  if (!orgId || typeof orgId !== 'string') {
    logger.warn({ event: payload.event }, 'Paystack webhook: no org_id in metadata')
    return NextResponse.json({ success: false, error: 'No org_id in metadata' }, { status: 400 })
  }

  try {
    switch (payload.event) {
      case 'charge.success': {
        // Never grant from the webhook body alone: ask Paystack for its own record of the payment and
        // check status, currency, amount and plan against it. A network or provider failure throws, which
        // releases the replay record and answers 500 so Paystack retries; a payment that does not
        // qualify is final, so it is logged and answered 200.
        const reference = typeof payload.data.reference === 'string' ? payload.data.reference : ''
        if (!reference) {
          logger.warn({ orgId }, 'Paystack webhook: charge.success without a reference; not granting')
          return NextResponse.json({ success: true, granted: false })
        }
        const verified = await verifyTransaction(reference)
        const assessment = assessPaystackPayment(verified, reference)
        if (!assessment.ok) {
          logger.error({ orgId, reference, reason: assessment.reason }, 'Paystack webhook: payment did not qualify for a plan; not granting')
          return NextResponse.json({ success: true, granted: false })
        }
        const planCode = (payload.data as { plan?: { plan_code: string } | null }).plan?.plan_code ?? null
        const { data, error } = await supabaseAdmin
          .from(TABLES.organizations)
          .update({
            plan: assessment.plan,
            subscription_status: 'active',
            plan_code: planCode,
            current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          })
          .eq('id', assessment.orgId)
          .select('id')
          .maybeSingle()
        // A failed save or missing organization must not be acknowledged as successful.
        if (error) throw error
        if (!data) throw new Error('Paystack payment organization does not exist')
        await restorePlanPausedWorkflows(assessment.orgId, assessment.plan as 'pro' | 'enterprise')
        // Paystack reports minor units. A failed receipt answers 500 so Paystack retries; recording is once per reference.
        await recordBillingPayment({ orgId: assessment.orgId, provider: 'paystack', providerRef: reference, plan: assessment.plan as 'pro' | 'enterprise', currency: PAYSTACK_CURRENCY, amountMinor: Number(verified.data?.amount) })
        break
      }

      case 'subscription.create': {
        // The event carries no transaction to verify, so the plan comes only from the plan code Paystack
        // attaches (compared with our configured codes), never from metadata.
        const planCode = (payload.data as { plan?: { plan_code: string } | null }).plan?.plan_code ?? null
        const plan = inferPlanFromCode(planCode)
        if (plan === 'free') {
          logger.warn({ orgId, planCode }, 'Paystack webhook: subscription.create with an unknown plan code; not granting')
          break
        }
        const { data, error } = await supabaseAdmin
          .from(TABLES.organizations)
          .update({
            plan,
            subscription_status: 'active',
            plan_code: planCode,
            current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          })
          .eq('id', orgId)
          .select('id')
          .maybeSingle()
        if (error) throw error
        if (!data) throw new Error('Paystack subscription organization does not exist')
        await restorePlanPausedWorkflows(orgId, plan as 'pro' | 'enterprise')
        break
      }

      case 'subscription.disable':
      case 'invoice.payment_failed': {
        const { data, error } = await supabaseAdmin
          .from(TABLES.organizations)
          .update({
            subscription_status: payload.event === 'subscription.disable' ? 'cancelled' : 'past_due',
          })
          .eq('id', orgId)
          .select('id')
          .maybeSingle()
        if (error) throw error
        if (!data) throw new Error('Paystack subscription organization does not exist')
        break
      }

      case 'subscription.expiring': {
        // Just log; the billing cron will handle the actual downgrade
        // when the subscription truly expires.
        logger.info({ orgId }, 'Paystack webhook: subscription expiring soon')
        break
      }

      default:
        // Unknown event — acknowledge so Paystack doesn't retry.
        logger.info({ event: payload.event }, 'Paystack webhook: unhandled event')
        break
    }
  } catch (error) {
    logger.error({ error, event: payload.event }, 'Paystack webhook: handler error')
    // Release the replay record, or Paystack's retry would be answered as a duplicate and never processed.
    await releaseWebhookReplayRecord(PAYSTACK_WEBHOOK_EVENTS_TABLE, eventHash, 'Paystack webhook')
    return NextResponse.json({ success: false, error: 'Handler error' }, { status: 500 })
  }

  return NextResponse.json({ success: true })
}

function inferPlanFromCode(planCode: string | null): string {
  if (!planCode) return 'free'
  if (process.env.PAYSTACK_PRO_PLAN_CODE && planCode === process.env.PAYSTACK_PRO_PLAN_CODE) return 'pro'
  if (process.env.PAYSTACK_ENTERPRISE_PLAN_CODE && planCode === process.env.PAYSTACK_ENTERPRISE_PLAN_CODE) return 'enterprise'
  return 'free'
}
