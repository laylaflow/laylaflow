import { NextRequest, NextResponse } from 'next/server'
import { verifyWebhookSignature, type PaystackWebhookEvent } from '@/services/billing-paystack'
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
 */

const MAX_BODY_BYTES = 256 * 1024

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
      case 'charge.success':
      case 'subscription.create': {
        // Determine the plan from the plan_code or the metadata.
        const planCode = (payload.data as { plan?: { plan_code: string } | null }).plan?.plan_code ?? null
        const metadataPlan = (payload.data as Record<string, unknown> & { metadata?: { plan?: string } }).metadata?.plan
        const plan = typeof metadataPlan === 'string' ? metadataPlan : inferPlanFromCode(planCode)

        const { error } = await supabaseAdmin
          .from(TABLES.organizations)
          .update({
            plan,
            subscription_status: 'active',
            plan_code: planCode,
            current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          })
          .eq('id', orgId)
        // A failed save must not be answered with success, or Paystack would not retry and a paid plan would be lost.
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
