/**
 * Flutterwave billing service.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * Implements the Flutterwave v3 Standard payment flow:
 *  - initializePayment: creates a payment, returns the hosted payment link
 *  - verifyTransactionByReference: server-side verification after payment
 *  - verifyWebhookHash: the `verif-hash` header check on webhook events
 *
 * Flutterwave's webhook contract is a plain shared secret: the merchant
 * configures a secret hash and Flutterwave sends it in the `verif-hash`
 * header. The comparison is constant-time. The raw body is NOT signed, so
 * the webhook route pairs this check with the sha256 replay guard
 * (migration 0105) to detect reprocessing.
 *
 * Outbound calls go through safeFetch (address-pinned, no redirects) to the
 * fixed provider base URL. Network functions accept a fetchImpl override so
 * tests never touch DNS.
 *
 * Env: FLUTTERWAVE_SECRET_KEY, FLUTTERWAVE_SECRET_HASH.
 */

import { safeFetch } from '@/lib/safe-fetch'

const FLW_BASE_URL = 'https://api.flutterwave.com/v3'

export type FetchImpl = typeof safeFetch

function getSecretKey(): string {
  const key = process.env.FLUTTERWAVE_SECRET_KEY
  if (!key) throw new Error('FLUTTERWAVE_SECRET_KEY is not set')
  return key
}

function getSecretHash(): string {
  const hash = process.env.FLUTTERWAVE_SECRET_HASH
  if (!hash) throw new Error('FLUTTERWAVE_SECRET_HASH is not set')
  return hash
}

/** Constant-time equality for two secret strings of equal length semantics. */
function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let mismatch = 0
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return mismatch === 0
}

/**
 * Verify the `verif-hash` webhook header against the configured secret hash.
 * False for missing/empty/mismatched values; no exception on bad input, so
 * unauthenticated callers cannot trigger error paths.
 */
export function verifyWebhookHash(headerValue: string | null): boolean {
  if (!headerValue) return false
  try {
    return constantTimeEquals(getSecretHash(), headerValue)
  } catch {
    return false
  }
}

export interface FlutterwaveInitializeParams {
  /** Merchant-defined transaction reference (unique per attempt). */
  txRef: string
  /** Amount in MAJOR units (Flutterwave v3 takes e.g. 2600 KES, 20 USD). */
  amount: number
  /** ISO 4217 currency code. */
  currency: string
  /** Customer email. */
  email: string
  /** Redirect URL after payment completes. */
  redirectUrl?: string
  /** Arbitrary metadata echoed back on the webhook (org_id, plan). */
  meta?: Record<string, unknown>
}

export interface FlutterwaveInitializeResult {
  status: string
  message: string
  data: { link: string }
}

/**
 * Create a Flutterwave Standard payment. Returns the hosted link the
 * frontend should redirect to. `status` is Flutterwave's own
 * "success" | "error" field, surfaced verbatim to the caller.
 */
export async function initializePayment(
  params: FlutterwaveInitializeParams,
  fetchImpl: FetchImpl = safeFetch,
): Promise<FlutterwaveInitializeResult> {
  const res = await fetchImpl(`${FLW_BASE_URL}/payments`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${getSecretKey()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      tx_ref: params.txRef,
      amount: params.amount,
      currency: params.currency,
      payment_options: 'card,mobilemoneyghana,mpesa,ussd,banktransfer',
      ...(params.redirectUrl ? { redirect_url: params.redirectUrl } : {}),
      customer: { email: params.email },
      meta: params.meta ?? {},
    }),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => 'unknown error')
    throw new Error(`Flutterwave initialize failed (${res.status}): ${text.slice(0, 500)}`)
  }
  return res.json() as Promise<FlutterwaveInitializeResult>
}

export interface FlutterwaveVerifyResult {
  status: string
  message: string
  data: {
    id: number
    tx_ref: string
    amount: number
    currency: string
    status: 'successful' | 'failed' | 'pending' | 'abandoned'
    customer: { email: string }
    meta: Record<string, unknown> | null
    created_at: string
  }
}

/**
 * Server-side verification by transaction reference. This MUST be consulted
 * before granting access — never trust the redirect or the callback alone.
 */
export async function verifyTransactionByReference(
  txRef: string,
  fetchImpl: FetchImpl = safeFetch,
): Promise<FlutterwaveVerifyResult> {
  const res = await fetchImpl(`${FLW_BASE_URL}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(txRef)}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${getSecretKey()}` },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => 'unknown error')
    throw new Error(`Flutterwave verify failed (${res.status}): ${text.slice(0, 500)}`)
  }
  return res.json() as Promise<FlutterwaveVerifyResult>
}

export const FLUTTERWAVE_CURRENCY = 'KES'

/** The price of a plan in whole KES, from the same settings the payment was started with; null when not configured. */
export function flutterwavePlanAmount(plan: 'pro' | 'enterprise'): number | null {
  const n = Number(process.env[plan === 'pro' ? 'FLUTTERWAVE_PRO_AMOUNT' : 'FLUTTERWAVE_ENTERPRISE_AMOUNT'])
  return Number.isFinite(n) && n > 0 ? n : null
}

export type FlutterwaveAssessment = { ok: true; orgId: string; plan: 'pro' | 'enterprise' } | { ok: false; reason: string }

/**
 * Decide from Flutterwave's own record of the payment (not the webhook body) whether a plan may be
 * granted: successful, the transaction the webhook named, charged in KES, amount covers the plan.
 * The organization and plan come from the verified record's meta.
 */
export function assessFlutterwavePayment(verified: FlutterwaveVerifyResult, txRef: string): FlutterwaveAssessment {
  const d = verified?.data
  if (verified?.status !== 'success' || !d) return { ok: false, reason: 'Flutterwave has no record of this payment' }
  if (d.status !== 'successful') return { ok: false, reason: `Payment status is ${String(d.status)}` }
  if (d.tx_ref !== txRef) return { ok: false, reason: 'Reference does not match' }
  if (d.currency !== FLUTTERWAVE_CURRENCY) return { ok: false, reason: `Unexpected currency ${String(d.currency)}` }
  const plan = d.meta?.plan
  const orgId = d.meta?.org_id
  if (plan !== 'pro' && plan !== 'enterprise') return { ok: false, reason: 'Verified payment names no plan' }
  if (typeof orgId !== 'string' || !orgId) return { ok: false, reason: 'Verified payment names no organization' }
  const price = flutterwavePlanAmount(plan)
  if (price === null) return { ok: false, reason: `The ${plan} price is not configured` }
  if (!(Number(d.amount) >= price)) return { ok: false, reason: `Amount ${String(d.amount)} is below the ${plan} price` }
  return { ok: true, orgId, plan }
}

/** The subset of the Flutterwave webhook payload this codebase consumes. */
export interface FlutterwaveWebhookEvent {
  event: string
  data: {
    id?: number
    tx_ref?: string
    amount?: number
    currency?: string
    status?: string
    customer?: { email?: string }
    meta?: { org_id?: string; plan?: string } | Record<string, unknown> | null
  }
}

/** Only a successful charge grants a plan; everything else is acknowledged. */
export function isSuccessfulCharge(event: FlutterwaveWebhookEvent): boolean {
  const status = typeof event.data?.status === 'string' ? event.data.status.toLowerCase() : ''
  if (event.event === 'payment.completed') return status === 'successful'
  if (event.event === 'charge.completed') return status === 'successful'
  return false
}
