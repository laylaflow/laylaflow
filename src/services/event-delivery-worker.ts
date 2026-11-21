/**
 * Event delivery worker — the read side of native webhook subscriptions.
 *
 * One BullMQ job per delivery row. The handler:
 *   1. claims the row atomically (`claim_event_delivery` RPC, worker-fenced),
 *   2. loads the subscription and decrypts the signing secret,
 *   3. delivers the stored envelope through `safeFetch` (DNS pinning,
 *      private-IP rejection, HTTPS-only, redirects never followed) with the
 *      timestamped HMAC signature contract of `verifyLaylaFlowTimestampedHmac`,
 *   4. settles the row (`settle_event_delivery` RPC): delivered / exponential
 *      retry with jitter / dead-letter + subscription auto-pause.
 *
 * A crashed worker leaves the row 'delivering'; the reconciliation sweep
 * requeues it. The queue job itself is best-effort — the durable row is the
 * source of truth.
 */

import crypto from 'node:crypto'
import logger from '@/lib/logger'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { safeFetch } from '@/lib/safe-fetch'
import { createWorker } from './queue-manager'
import { DELIVERY_QUEUE, decryptSubscriptionSecret } from './event-subscription-service'
import { signLaylaFlowEventDelivery } from './webhook-signatures'
import type { EventEnvelope } from './event-catalog'

export const DELIVERY_TIMEOUT_MS = Number(process.env.EVENT_DELIVERY_TIMEOUT_MS || 15_000)
export const AUTO_PAUSE_THRESHOLD = Math.max(3, Number(process.env.EVENT_AUTO_PAUSE_THRESHOLD || 25))

/** Pure response classification — exported for tests. */
export function classifyDeliveryOutcome(status: number | null): 'delivered' | 'failed' {
  // 2xx: acknowledged. 410 Gone: the receiver explicitly retired the target —
  // retrying would only produce noise, and the ledger records the 410.
  if (status !== null && ((status >= 200 && status <= 299) || status === 410)) return 'delivered'
  return 'failed'
}

interface ClaimedDelivery {
  id: string
  subscription_id: string
  org_id: string
  event_type: string
  event_id: string
  payload: EventEnvelope
  attempt: number
  max_attempts: number
}

interface SubscriptionForDelivery {
  id: string
  endpoint_url: string
  secret_encrypted: string
  secret_version: number
  status: string
}

export async function handleEventDeliveryJob(job: { id: string; data: Record<string, unknown> }): Promise<void> {
  const deliveryId = typeof job.data.deliveryId === 'string' ? job.data.deliveryId : ''
  if (!deliveryId) {
    logger.warn({ jobId: job.id }, 'Event delivery job is missing deliveryId')
    return
  }
  const workerId = `evw-${crypto.randomUUID()}`

  // 1. Claim (fenced). A row already delivered/claimed/dead returns nothing.
  const { data: claimedRows, error: claimError } = await supabaseAdmin.rpc('claim_event_delivery', {
    p_delivery_id: deliveryId,
    p_worker_id: workerId,
  })
  if (claimError) {
    logger.error({ error: claimError, deliveryId }, 'Could not claim event delivery')
    return
  }
  const claimed = (claimedRows as unknown as ClaimedDelivery[] | null)?.[0]
  if (!claimed) return

  // 2. Load the subscription. A deleted subscription cascaded this row away;
  // the claim would have returned nothing.
  const { data: subscriptionRow, error: subscriptionError } = await supabaseAdmin
    .from(TABLES.event_subscriptions)
    .select('id, endpoint_url, secret_encrypted, secret_version, status')
    .eq('id', claimed.subscription_id)
    .maybeSingle()
  if (subscriptionError) {
    logger.error({ error: subscriptionError, deliveryId }, 'Could not load subscription for delivery')
    return // row stays 'delivering'; the stuck-recovery sweep requeues it
  }
  const subscription = subscriptionRow as unknown as SubscriptionForDelivery | null
  if (!subscription) return

  // 3. Paused or disabled subscriptions hold deliveries without counting a
  // failure — resuming re-enters the normal schedule.
  if (subscription.status !== 'active') {
    await settle(deliveryId, workerId, 'paused', null, null)
    return
  }

  // 4. Sign and deliver. The envelope is the stored payload — redeliveries
  // send byte-identical bodies.
  let body: string
  try {
    body = JSON.stringify(claimed.payload)
  } catch {
    await settle(deliveryId, workerId, 'failed', null, 'Event payload is not serializable')
    return
  }

  const secret = await decryptSubscriptionSecret(subscription.secret_encrypted)
  const timestampSeconds = Math.floor(Date.now() / 1000)
  const signature = signLaylaFlowEventDelivery(secret, timestampSeconds, body)

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'user-agent': 'LaylaFlow-Webhooks/1.0',
    'x-webhook-signature': signature,
    'x-webhook-timestamp': String(timestampSeconds),
    // Send the LaylaFlow namespace for new receivers while retaining the
    // original FlowPilot headers for already-integrated customer endpoints.
    'x-laylaflow-event-id': claimed.event_id,
    'x-laylaflow-event-type': claimed.event_type,
    'x-laylaflow-delivery-id': claimed.id,
    'x-laylaflow-secret-version': String(subscription.secret_version),
    'x-flowpilot-event-id': claimed.event_id,
    'x-flowpilot-event-type': claimed.event_type,
    'x-flowpilot-delivery-id': claimed.id,
    'x-flowpilot-secret-version': String(subscription.secret_version),
  }

  let outcome: 'delivered' | 'failed'
  let responseStatus: number | null = null
  let responseError: string | null = null
  try {
    // safeFetch is mandatory here: the endpoint URL is user-controlled, so
    // delivery without DNS pinning + private-IP rejection would be a
    // server-side request forgery pivot into the deployment network.
    const response = await safeFetch(subscription.endpoint_url, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    })
    responseStatus = response.status
    outcome = classifyDeliveryOutcome(responseStatus)
    if (outcome === 'failed') responseError = `Endpoint responded with HTTP ${response.status}`
  } catch (error) {
    outcome = 'failed'
    responseError = error instanceof Error ? error.message : 'Delivery failed'
  }

  // 5. Settle. Bounded error text; the payload is never logged.
  await settle(deliveryId, workerId, outcome, responseStatus, responseError ? responseError.slice(0, 500) : null)
}

async function settle(
  deliveryId: string,
  workerId: string,
  outcome: 'delivered' | 'failed' | 'paused',
  responseStatus: number | null,
  error: string | null,
): Promise<void> {
  const { data: result, error: settleError } = await supabaseAdmin.rpc('settle_event_delivery', {
    p_delivery_id: deliveryId,
    p_worker_id: workerId,
    p_outcome: outcome,
    p_response_status: responseStatus,
    p_error: error,
    p_pause_threshold: AUTO_PAUSE_THRESHOLD,
  })
  if (settleError) {
    logger.error({ error: settleError, deliveryId, outcome }, 'Could not settle event delivery')
    return
  }
  const verdict = Array.isArray(result) ? result[0] : result
  if (verdict === 'retry_scheduled' || verdict === 'dead') {
    logger.warn({ deliveryId, outcome, verdict, responseStatus }, 'Event delivery not acknowledged')
  }
}

export async function startEventDeliveryWorker(): Promise<void> {
  await createWorker(DELIVERY_QUEUE, handleEventDeliveryJob, { concurrency: 5 })
  logger.info({ queue: DELIVERY_QUEUE, concurrency: 5 }, 'Event delivery worker started')
}
