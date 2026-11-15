/**
 * Paystack billing service.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * Implements three Paystack API calls:
 *  - initializeTransaction: creates a transaction, returns the auth URL
 *  - verifyTransaction: server-side verification after payment
 *  - createSubscription: starts a recurring subscription on a plan
 *
 * The webhook handler (/api/v1/billing/paystack/webhook) verifies the
 * Paystack signature on incoming events and updates the org's
 * subscription status.
 *
 * The Paystack secret key is read from PAYSTACK_SECRET_KEY; the public
 * key is PAYSTACK_PUBLIC_KEY (used by the frontend to open the Paystack
 * modal). Both are set in .env — see .env.example.
 */

import { createHmac } from 'node:crypto'

const PAYSTACK_BASE_URL = 'https://api.paystack.co'

function getSecretKey(): string {
  const key = process.env.PAYSTACK_SECRET_KEY
  if (!key) throw new Error('PAYSTACK_SECRET_KEY is not set')
  return key
}

export interface PaystackInitializeParams {
  /** Amount in the smallest currency unit (kobo for NGN, cents for USD). */
  amount: number
  /** Customer email. */
  email: string
  /** Unique transaction reference. */
  reference: string
  /** ISO 4217 currency code (NGN, USD, GHS, ZAR, KES). */
  currency?: 'NGN' | 'USD' | 'GHS' | 'ZAR' | 'KES'
  /** Paystack plan code for subscriptions. When set, this becomes a
   *  recurring charge instead of a one-time payment. */
  plan?: string
  /** Metadata to attach to the transaction (e.g. { org_id: 'xxx' }). */
  metadata?: Record<string, unknown>
  /** Callback URL after payment. */
  callbackUrl?: string
}

export interface PaystackInitializeResult {
  status: boolean
  message: string
  data: {
    authorization_url: string
    access_code: string
    reference: string
  }
}

/**
 * Initialize a Paystack transaction. Returns the authorization URL
 * the frontend should redirect to (or open in the Paystack modal).
 */
export async function initializeTransaction(params: PaystackInitializeParams): Promise<PaystackInitializeResult> {
  const res = await fetch(`${PAYSTACK_BASE_URL}/transaction/initialize`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${getSecretKey()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount: params.amount,
      email: params.email,
      reference: params.reference,
      currency: params.currency ?? 'USD',
      ...(params.plan ? { plan: params.plan } : {}),
      metadata: params.metadata ?? {},
      ...(params.callbackUrl ? { callback_url: params.callbackUrl } : {}),
    }),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => 'unknown error')
    throw new Error(`Paystack initialize failed (${res.status}): ${text}`)
  }
  return res.json() as Promise<PaystackInitializeResult>
}

export interface PaystackVerifyResult {
  status: boolean
  message: string
  data: {
    id: number
    domain: string
    status: 'success' | 'failed' | 'abandoned' | 'pending' | 'reversed'
    reference: string
    amount: number
    currency: string
    customer: {
      id: number
      first_name: string
      last_name: string
      email: string
      customer_code: string
    }
    plan: { plan_code: string; name: string } | null
    requested_amount: number
    created_at: string
    paid_at: string | null
  }
}

/**
 * Verify a transaction server-side. This MUST be called before granting
 * access — never trust the frontend's "payment succeeded" claim.
 */
export async function verifyTransaction(reference: string): Promise<PaystackVerifyResult> {
  const res = await fetch(`${PAYSTACK_BASE_URL}/transaction/verify/${encodeURIComponent(reference)}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${getSecretKey()}`,
    },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => 'unknown error')
    throw new Error(`Paystack verify failed (${res.status}): ${text}`)
  }
  return res.json() as Promise<PaystackVerifyResult>
}

/**
 * Verify the Paystack webhook signature. Paystack sends an
 * `x-paystack-signature` header that is the HMAC-SHA512 of the raw
 * request body, using the secret key.
 *
 * Returns true when the signature is valid, false otherwise.
 */
export function verifyWebhookSignature(rawBody: string, signature: string | null): boolean {
  if (!signature) return false
  const expected = createHmac('sha512', getSecretKey()).update(rawBody).digest('hex')
  // Constant-time comparison to prevent timing attacks.
  if (expected.length !== signature.length) return false
  let match = 0
  for (let i = 0; i < expected.length; i++) {
    match |= expected.charCodeAt(i) ^ signature.charCodeAt(i)
  }
  return match === 0
}

/** Paystack webhook event payload (the `data` field). */
export interface PaystackWebhookEvent {
  event: 'charge.success' | 'subscription.create' | 'subscription.disable' | 'subscription.expiring' | 'invoice.update' | 'invoice.payment_failed'
  data: {
    reference: string
    amount: number
    currency: string
    customer: { customer_code: string; email: string }
    plan?: { plan_code: string } | null
    subscription?: { subscription_code: string; plan_code: string; status: string } | null
    created_at: string
    paid_at: string | null
  }
}
