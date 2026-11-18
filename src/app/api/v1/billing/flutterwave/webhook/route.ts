import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { verifyWebhookHash, isSuccessfulCharge, verifyTransactionByReference, assessFlutterwavePayment, type FlutterwaveWebhookEvent } from '@/services/billing-flutterwave'
import { readRawBodyWithLimit } from '@/services/http-utils'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'

/**
 * POST /api/v1/billing/flutterwave/webhook
 *
 * Public ingress for Flutterwave webhook events. Unauthenticated by design,
 * protected by the `verif-hash` shared secret (constant-time compare) plus
 * the sha256 replay guard of migration 0105: the same raw body is answered
 * 200 without processing again, and an event that cannot be recorded fails
 * 500 closed so a replay of it could never slip through.
 *
 * Grants follow the same contract as the Paystack webhook: plan + period are
 * only ever written from data the signed-in payload carries (meta.org_id and
 * meta.plan), and a failed database write is answered 500 so Flutterwave
 * retries rather than a paid plan being lost.
 */

const MAX_BODY_BYTES = 256 * 1024
const FLW_WEBHOOK_EVENTS_TABLE = 'flutterwave_webhook_events'
const REPLAY_GUARD_RETENTION_DAYS = 90

export async function POST(req: Request) {
  let rawBody: string
  try {
    rawBody = await readRawBodyWithLimit(req, MAX_BODY_BYTES)
  } catch {
    return NextResponse.json({ success: false, error: 'Payload too large' }, { status: 413 })
  }

  const hash = req.headers.get('verif-hash')
  if (!verifyWebhookHash(hash)) {
    logger.warn({ hasHash: !!hash }, 'Flutterwave webhook: invalid verif-hash')
    return NextResponse.json({ success: false, error: 'Invalid signature' }, { status: 401 })
  }

  // ── Replay guard: identical contract to the Paystack webhook ──
  const eventHash = createHash('sha256').update(rawBody).digest('hex')
  try {
    await supabaseAdmin
      .from(FLW_WEBHOOK_EVENTS_TABLE)
      .delete()
      .lt('received_at', new Date(Date.now() - REPLAY_GUARD_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString())
  } catch (cleanupError) {
    logger.warn({ err: cleanupError }, 'Flutterwave webhook: replay-guard retention cleanup failed')
  }
  const { error: dedupeError } = await supabaseAdmin
    .from(FLW_WEBHOOK_EVENTS_TABLE)
    .insert({ event_hash: eventHash })
  if (dedupeError) {
    if (dedupeError.code === '23505') {
      logger.info({ hash: eventHash.slice(0, 12) }, 'Flutterwave webhook: duplicate delivery answered without re-processing')
      return NextResponse.json({ success: true, duplicate: true }, { status: 200 })
    }
    logger.error({ err: dedupeError, hash: eventHash.slice(0, 12) }, 'Flutterwave webhook: replay guard could not record the event')
    return NextResponse.json({ success: false, error: 'Replay guard unavailable' }, { status: 500 })
  }

  let payload: FlutterwaveWebhookEvent
  try {
    payload = JSON.parse(rawBody) as FlutterwaveWebhookEvent
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON' }, { status: 400 })
  }

  if (!isSuccessfulCharge(payload)) {
    logger.info({ event: payload?.event }, 'Flutterwave webhook: unhandled or unsuccessful event')
    return NextResponse.json({ success: true })
  }

  const meta = (payload.data?.meta ?? {}) as Record<string, unknown>
  const orgId = typeof meta.org_id === 'string' ? meta.org_id : ''
  const plan = meta.plan === 'pro' || meta.plan === 'enterprise' ? meta.plan : ''
  if (!orgId || !plan) {
    logger.warn({ event: payload.event }, 'Flutterwave webhook: missing org_id or plan in meta')
    return NextResponse.json({ success: false, error: 'No org_id in metadata' }, { status: 400 })
  }

  try {
    // Never grant from the webhook body alone: ask Flutterwave for its own record of the payment and check
    // status, currency, amount and plan against it. A network or provider failure throws, which releases the
    // replay record and answers 500 so Flutterwave retries; a payment that does not qualify is final, so it
    // is logged and answered 200.
    const txRef = typeof payload.data?.tx_ref === 'string' ? payload.data.tx_ref : ''
    if (!txRef) {
      logger.warn({ orgId }, 'Flutterwave webhook: successful charge without tx_ref; not granting')
      return NextResponse.json({ success: true, granted: false })
    }
    const assessment = assessFlutterwavePayment(await verifyTransactionByReference(txRef), txRef)
    if (!assessment.ok) {
      logger.error({ orgId, txRef, reason: assessment.reason }, 'Flutterwave webhook: payment did not qualify for a plan; not granting')
      return NextResponse.json({ success: true, granted: false })
    }
    const { error } = await supabaseAdmin
      .from(TABLES.organizations)
      .update({
        plan: assessment.plan,
        subscription_status: 'active',
        current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      })
      .eq('id', assessment.orgId)
    // A failed save must not be answered with success, or Flutterwave would
    // not retry and a paid plan would be lost.
    if (error) throw error
  } catch (error) {
    logger.error({ error, event: payload.event }, 'Flutterwave webhook: handler error')
    // Release the replay record, or Flutterwave's retry would be answered as a duplicate and never processed.
    await supabaseAdmin.from(FLW_WEBHOOK_EVENTS_TABLE).delete().eq('event_hash', eventHash)
      .then(undefined, (releaseError: unknown) => logger.error({ releaseError }, 'Flutterwave webhook: could not release the replay record'))
    return NextResponse.json({ success: false, error: 'Handler error' }, { status: 500 })
  }

  return NextResponse.json({ success: true })
}
