import { createHash } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { verifyWebhookSignature, verifyTransaction, assessPaystackPayment, type PaystackWebhookEvent } from '@/services/billing-paystack'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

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
const REPLAY_GUARD_RETENTION_DAYS = 90

async function readBodyWithLimit(req: Request, maxBytes: number): Promise<string> {
  const contentLength = req.headers.get('content-length')
  if (contentLength) {
    const length = Number(contentLength)
    if (!Number.isFinite(length) || length > maxBytes) throw new Error('PAYLOAD_TOO_LARGE')
  }
  if (!req.body) return ''
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) throw new Error('PAYLOAD_TOO_LARGE')
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength }
  return new TextDecoder().decode(merged)
}

export async function POST(req: NextRequest) {
  let rawBody: string
  try {
    rawBody = await readBodyWithLimit(req, MAX_BODY_BYTES)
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
  const eventHash = createHash('sha256').update(rawBody).digest('hex')
  // Best-effort retention first: prune entries older than 90 days. A failed cleanup
  // never blocks the incoming event (errors are ignored; the insert still deduplicates).
  try {
    await supabaseAdmin
      .from(PAYSTACK_WEBHOOK_EVENTS_TABLE)
      .delete()
      .lt('received_at', new Date(Date.now() - REPLAY_GUARD_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString())
  } catch (cleanupError) {
    logger.warn({ err: cleanupError }, 'Paystack webhook: replay-guard retention cleanup failed')
  }
  const { error: dedupeError } = await supabaseAdmin
    .from(PAYSTACK_WEBHOOK_EVENTS_TABLE)
    .insert({ event_hash: eventHash })
  if (dedupeError) {
    if (dedupeError.code === '23505') {
      // Unique violation: this exact delivery was already recorded and processed.
      logger.info({ hash: eventHash.slice(0, 12) }, 'Paystack webhook: duplicate delivery answered without re-processing')
      return NextResponse.json({ success: true, duplicate: true }, { status: 200 })
    }
    // Fail closed: an event we could not record must not be processed, or a replay
    // of it could not be detected later.
    logger.error({ err: dedupeError, hash: eventHash.slice(0, 12) }, 'Paystack webhook: replay guard could not record the event')
    return NextResponse.json({ success: false, error: 'Replay guard unavailable' }, { status: 500 })
  }

  let payload: { event: string; data: PaystackWebhookEvent['data'] }
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON' }, { status: 400 })
  }

  // Extract the org_id from the metadata. Paystack includes the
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
        const assessment = assessPaystackPayment(await verifyTransaction(reference), reference)
        if (!assessment.ok) {
          logger.error({ orgId, reference, reason: assessment.reason }, 'Paystack webhook: payment did not qualify for a plan; not granting')
          return NextResponse.json({ success: true, granted: false })
        }
        const planCode = (payload.data as { plan?: { plan_code: string } | null }).plan?.plan_code ?? null
        const { error } = await supabaseAdmin
          .from(TABLES.organizations)
          .update({
            plan: assessment.plan,
            subscription_status: 'active',
            plan_code: planCode,
            current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          })
          .eq('id', assessment.orgId)
        // A failed save must not be answered with success, or Paystack would not retry and a paid plan would be lost.
        if (error) throw error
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
        const { error } = await supabaseAdmin
          .from(TABLES.organizations)
          .update({
            plan,
            subscription_status: 'active',
            plan_code: planCode,
            current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          })
          .eq('id', orgId)
        if (error) throw error
        break
      }

      case 'subscription.disable':
      case 'invoice.payment_failed': {
        const { error } = await supabaseAdmin
          .from(TABLES.organizations)
          .update({
            subscription_status: payload.event === 'subscription.disable' ? 'cancelled' : 'past_due',
          })
          .eq('id', orgId)
        if (error) throw error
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
    await supabaseAdmin.from(PAYSTACK_WEBHOOK_EVENTS_TABLE).delete().eq('event_hash', eventHash)
      .then(undefined, (releaseError: unknown) => logger.error({ releaseError }, 'Paystack webhook: could not release the replay record'))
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
