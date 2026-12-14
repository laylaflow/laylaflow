import { NextResponse } from 'next/server'
import { restorePlanPausedWorkflows } from '@/lib/plan-limits'
import { parseStkCallback, queryStkStatus as defaultQueryStkStatus } from '@/services/billing-mpesa'
import { readRawBodyWithLimit } from '@/services/http-utils'
import { acquireWebhookReplayGuard, releaseWebhookReplayRecord } from '@/services/webhook-replay-guard'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { recordBillingPayment, toMinor } from '@/services/billing-ledger'

/**
 * POST /api/v1/billing/mpesa/callback
 *
 * Public ingress for Daraja STK push callbacks. Daraja does NOT sign
 * callback bodies, so trust is established in three independent steps:
 *
 *  1. Binding: the CheckoutRequestID must match a row WE issued
 *     (mpesa_stk_requests, migration 0105). Anything else is dropped.
 *  2. Server-side verification: the status is re-queried from Daraja's
 *     status API — the callback body alone never grants a plan.
 *  3. Replay guard: the sha256 of the raw body is recorded
 *     (mpesa_callback_events); a duplicate delivery is answered 200
 *     without reprocessing, and an unrecordable event fails 500 closed.
 *
 * The org and plan come from the issued row, never from the callback body.
 */

const MAX_BODY_BYTES = 256 * 1024
const MPESA_CALLBACK_EVENTS_TABLE = 'mpesa_callback_events'

// Dependency seam (same spirit as defaultRunWorkflowDeps in mcp-run-tool):
// the route defaults to the real Daraja status query; tests replace it so no
// test ever touches DNS. Production behavior is unchanged.
type StkStatusQuery = typeof defaultQueryStkStatus
let statusQuery: StkStatusQuery = defaultQueryStkStatus

/** Test seam: replace the Daraja status query for the lifetime of a test. */
export function setStatusQueryForTest(fn: StkStatusQuery): void {
  statusQuery = fn
}

export async function POST(req: Request) {
  let rawBody: string
  try {
    rawBody = await readRawBodyWithLimit(req, MAX_BODY_BYTES)
  } catch {
    return NextResponse.json({ success: false, error: 'Payload too large' }, { status: 413 })
  }

  const parsed = parseStkCallback(rawBody)
  if (!parsed) {
    logger.warn('M-Pesa callback: malformed or unexpected body')
    return NextResponse.json({ success: false, error: 'Invalid callback body' }, { status: 400 })
  }

  // ── Binding: only a checkout request we issued is processed ──
  const { data: issued, error: issuedError } = await supabaseAdmin
    .from('mpesa_stk_requests')
    .select('id, org_id, plan, status, amount, currency, merchant_request_id')
    .eq('checkout_request_id', parsed.checkoutRequestId)
    .maybeSingle()
  if (issuedError) {
    logger.error({ err: issuedError }, 'M-Pesa callback: could not read the STK ledger')
    return NextResponse.json({ success: false, error: 'Ledger unavailable' }, { status: 500 })
  }
  if (!issued || typeof issued.org_id !== 'string') {
    logger.warn({ checkoutRequestId: parsed.checkoutRequestId.slice(0, 12) }, 'M-Pesa callback: unknown checkout request')
    return NextResponse.json({ success: false, error: 'Unknown checkout request' }, { status: 400 })
  }

  // The issued ledger is authoritative for the amount, currency and plan.
  // A valid CheckoutRequestID alone is not enough: callback metadata is not signed.
  const issuedAmount = Number(issued.amount)
  if (
    !Number.isSafeInteger(issuedAmount) || issuedAmount <= 0 ||
    issued.currency !== 'KES' ||
    (issued.plan !== 'pro' && issued.plan !== 'enterprise') ||
    (parsed.resultCode === 0 && parsed.amount !== issuedAmount) ||
    (issued.merchant_request_id && parsed.merchantRequestId !== issued.merchant_request_id)
  ) {
    logger.warn({ checkoutRequestId: parsed.checkoutRequestId.slice(0, 12) }, 'M-Pesa callback: issued payment details do not match; not granting')
    return NextResponse.json({ success: false, error: 'Payment details do not match the issued request' }, { status: 400 })
  }

  // ── Replay guard ──
  const guard = await acquireWebhookReplayGuard(rawBody, {
    provider: 'M-Pesa callback',
    eventsTable: MPESA_CALLBACK_EVENTS_TABLE,
  })
  if (guard.status !== 'acquired') return guard.response
  const eventHash = guard.eventHash

  // ── Server-side verification: the callback body alone never grants ──
  let paid = false
  let verifiedResultCode: string | null = null
  try {
    const status = await statusQuery(parsed.checkoutRequestId)
    if (status.ResponseCode !== '0' || status.CheckoutRequestID !== parsed.checkoutRequestId) {
      throw new Error('Daraja status response does not match the issued checkout request')
    }
    if (typeof status.ResultCode !== 'string' || !/^\\d+$/.test(status.ResultCode)) {
      throw new Error('Daraja status response has no final transaction result')
    }
    verifiedResultCode = status.ResultCode
    paid = verifiedResultCode === '0'
  } catch (verifyError) {
    logger.error({ err: verifyError }, 'M-Pesa callback: status verification failed')
    // Release the replay record, or Daraja's retry would be answered as a
    // duplicate and never verified (same contract as Paystack/Flutterwave).
    await releaseWebhookReplayRecord(MPESA_CALLBACK_EVENTS_TABLE, eventHash, 'M-Pesa callback')
    return NextResponse.json({ success: false, error: 'Verification unavailable' }, { status: 500 })
  }

  if (!paid) {
    // Only a still-pending request may be marked failed; a settled one is never overwritten.
    const { error: failureUpdateError } = await supabaseAdmin
      .from('mpesa_stk_requests')
      .update({ status: `failed:${verifiedResultCode}`, updated_at: new Date().toISOString() })
      .eq('id', String(issued.id))
      .eq('status', 'pending')
    if (failureUpdateError) {
      await releaseWebhookReplayRecord(MPESA_CALLBACK_EVENTS_TABLE, eventHash, 'M-Pesa callback')
      logger.error({ err: failureUpdateError }, 'M-Pesa callback: could not persist failed payment status')
      return NextResponse.json({ success: false, error: 'Could not persist payment status' }, { status: 500 })
    }
    logger.info({ checkoutRequestId: parsed.checkoutRequestId.slice(0, 12) }, 'M-Pesa callback: not paid per Daraja status query')
    return NextResponse.json({ success: true })
  }

  try {
    // Claim the payment exactly once. The body hash only dedupes byte-identical deliveries; the
    // same paid CheckoutRequestID re-sent with different whitespace gets a new hash and would
    // otherwise extend the period again on every delivery. Of any number of concurrent or
    // repeated deliveries, only one flips the row from 'pending' and may activate the plan.
    const { data: claimed, error: claimError } = await supabaseAdmin
      .from('mpesa_stk_requests')
      .update({
        status: 'succeeded',
        merchant_request_id: parsed.merchantRequestId || undefined,
        updated_at: new Date().toISOString(),
      })
      .eq('id', String(issued.id))
      .eq('status', 'pending')
      .select('id')
      .maybeSingle()
    if (claimError) throw claimError
    if (!claimed) {
      logger.info({ checkoutRequestId: parsed.checkoutRequestId.slice(0, 12) }, 'M-Pesa callback: payment already processed, subscription not extended again')
      return NextResponse.json({ success: true, duplicate: true }, { status: 200 })
    }

    const { data: orgUpdate, error: orgError } = await supabaseAdmin
      .from(TABLES.organizations)
      .update({
        plan: String(issued.plan),
        subscription_status: 'active',
        current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      })
      .eq('id', String(issued.org_id))
      .select('id')
      .maybeSingle()
    let activationError: unknown = orgError ?? (!orgError && !orgUpdate ? new Error('Organization does not exist') : null)
    if (!activationError) {
      try {
        await restorePlanPausedWorkflows(String(issued.org_id), String(issued.plan) as 'pro' | 'enterprise')
      } catch (restoreError) {
        activationError = restoreError
      }
    }
    if (activationError) {
      // Hand the claim back so Daraja's retry can try again (the period end is absolute, so a retry is idempotent).
      await supabaseAdmin
        .from('mpesa_stk_requests')
        .update({ status: 'pending', updated_at: new Date().toISOString() })
        .eq('id', String(issued.id))
        .eq('status', 'succeeded')
      throw activationError
    }
    // M-Pesa amounts are whole shillings. A failed receipt hands the claim back so Daraja's retry runs again; recording is once per checkout request.
    try {
      await recordBillingPayment({ orgId: String(issued.org_id), provider: 'mpesa', providerRef: parsed.checkoutRequestId, plan: String(issued.plan) as 'pro' | 'enterprise', currency: 'KES', amountMinor: toMinor(Number(issued.amount)) })
    } catch (recordError) {
      await supabaseAdmin.from('mpesa_stk_requests').update({ status: 'pending', updated_at: new Date().toISOString() }).eq('id', String(issued.id)).eq('status', 'succeeded')
      throw recordError
    }
  } catch (error) {
    logger.error({ err: error }, 'M-Pesa callback: handler error')
    // Release the replay record, or Daraja's retry would be answered as a
    // duplicate and never processed (same contract as Paystack/Flutterwave).
    await releaseWebhookReplayRecord(MPESA_CALLBACK_EVENTS_TABLE, eventHash, 'M-Pesa callback')
    return NextResponse.json({ success: false, error: 'Handler error' }, { status: 500 })
  }

  return NextResponse.json({ success: true })
}
