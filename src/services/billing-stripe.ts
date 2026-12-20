/**
 * Stripe billing service: international card payments in the customer's own currency.
 *
 * Uses Stripe Checkout (hosted page, mode=payment) over plain HTTPS, no SDK. The plan is granted only
 * after the webhook verifies Stripe's signature AND re-reads the Checkout Session from Stripe, then
 * checks it is paid, in a configured currency, and covers that currency's price.
 *
 * Env:
 *   STRIPE_SECRET_KEY           server-only
 *   STRIPE_WEBHOOK_SECRET       the endpoint signing secret (whsec_...)
 *   STRIPE_PRO_PRICES           JSON of minor-unit amounts per currency, e.g. {"USD":2000,"EUR":1900,"GBP":1600}
 *   STRIPE_ENTERPRISE_PRICES    same shape
 *   STRIPE_DEFAULT_CURRENCY     used when the caller names none (default USD)
 * Stripe is off (the routes answer 503) until the secret key and at least one price are set.
 */
import { createHmac } from 'node:crypto'
import { safeFetch } from '@/lib/safe-fetch'
import { constantTimeEquals } from '@/lib/crypto'

const STRIPE_BASE_URL = 'https://api.stripe.com/v1'
export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300

export type FetchImpl = typeof safeFetch
export type StripePlan = 'pro' | 'enterprise'

function secretKey(): string {
  const key = process.env.STRIPE_SECRET_KEY
  if (!key) throw new Error('STRIPE_SECRET_KEY is not set')
  return key
}

/** Prices in minor units per upper-case currency code. Invalid entries are ignored, never guessed. */
export function stripePrices(plan: StripePlan): Record<string, number> {
  const raw = process.env[plan === 'pro' ? 'STRIPE_PRO_PRICES' : 'STRIPE_ENTERPRISE_PRICES']
  if (!raw) return {}
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return {} }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const out: Record<string, number> = {}
  for (const [code, amount] of Object.entries(parsed as Record<string, unknown>)) {
    const currency = code.trim().toUpperCase()
    if (/^[A-Z]{3}$/.test(currency) && typeof amount === 'number' && Number.isInteger(amount) && amount > 0) out[currency] = amount
  }
  return out
}

export function isStripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY) && (Object.keys(stripePrices('pro')).length > 0 || Object.keys(stripePrices('enterprise')).length > 0)
}

export function stripeDefaultCurrency(): string {
  const c = (process.env.STRIPE_DEFAULT_CURRENCY ?? 'USD').trim().toUpperCase()
  return /^[A-Z]{3}$/.test(c) ? c : 'USD'
}

/** Pick the currency to charge: the requested one when this plan has a price in it, else the default, else null. */
export function resolveStripeCurrency(plan: StripePlan, requested?: unknown): { currency: string; amount: number } | null {
  const prices = stripePrices(plan)
  const asked = typeof requested === 'string' ? requested.trim().toUpperCase() : ''
  if (asked && prices[asked] !== undefined) return { currency: asked, amount: prices[asked] }
  const fallback = stripeDefaultCurrency()
  if (prices[fallback] !== undefined) return { currency: fallback, amount: prices[fallback] }
  return null
}

export interface StripeCheckoutParams {
  orgId: string
  plan: StripePlan
  currency: string
  /** Minor units. */
  amount: number
  email: string
  reference: string
  successUrl: string
  cancelUrl: string
}

export async function createCheckoutSession(p: StripeCheckoutParams, fetchImpl: FetchImpl = safeFetch): Promise<{ id: string; url: string }> {
  const form = new URLSearchParams()
  form.set('mode', 'payment')
  form.set('client_reference_id', p.reference)
  form.set('customer_email', p.email)
  form.set('success_url', p.successUrl)
  form.set('cancel_url', p.cancelUrl)
  form.set('line_items[0][quantity]', '1')
  form.set('line_items[0][price_data][currency]', p.currency.toLowerCase())
  form.set('line_items[0][price_data][unit_amount]', String(p.amount))
  form.set('line_items[0][price_data][product_data][name]', `LaylaFlow ${p.plan === 'pro' ? 'Pro' : 'Enterprise'} (30 days)`)
  form.set('metadata[org_id]', p.orgId)
  form.set('metadata[plan]', p.plan)
  const res = await fetchImpl(`${STRIPE_BASE_URL}/checkout/sessions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey()}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': p.reference,
    },
    body: form.toString(),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => 'unknown error')
    throw new Error(`Stripe checkout failed (${res.status}): ${text.slice(0, 500)}`)
  }
  const json = await res.json() as { id?: string; url?: string }
  if (!json.id || !json.url) throw new Error('Stripe returned no checkout URL')
  return { id: json.id, url: json.url }
}

export interface StripeCheckoutSession {
  id: string
  object?: string
  payment_status?: string
  status?: string
  currency?: string
  amount_total?: number
  /** The payment intent id. Refund events carry this id, not the session id, so it is saved with the receipt. */
  payment_intent?: string | { id?: string } | null
  client_reference_id?: string | null
  metadata?: Record<string, string> | null
}

export async function retrieveCheckoutSession(id: string, fetchImpl: FetchImpl = safeFetch): Promise<StripeCheckoutSession> {
  const res = await fetchImpl(`${STRIPE_BASE_URL}/checkout/sessions/${encodeURIComponent(id)}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${secretKey()}` },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => 'unknown error')
    throw new Error(`Stripe session lookup failed (${res.status}): ${text.slice(0, 500)}`)
  }
  return res.json() as Promise<StripeCheckoutSession>
}

/**
 * Verify the `Stripe-Signature` header: `t=<unix>,v1=<hex>[,v1=<hex>...]`, HMAC-SHA256 of `${t}.${rawBody}`
 * with the endpoint secret. Rejects stale timestamps (replay of an old capture). Never throws.
 */
export function verifyStripeSignature(rawBody: string, header: string | null, now: number = Date.now()): boolean {
  const secret = process.env.STRIPE_WEBHOOK_SECRET
  if (!secret || !header) return false
  let timestamp = ''
  const signatures: string[] = []
  for (const part of header.split(',')) {
    const [k, v] = part.split('=')
    if (k?.trim() === 't' && v) timestamp = v.trim()
    else if (k?.trim() === 'v1' && v) signatures.push(v.trim())
  }
  const t = Number(timestamp)
  if (!timestamp || !Number.isInteger(t) || signatures.length === 0) return false
  if (Math.abs(now / 1000 - t) > STRIPE_SIGNATURE_TOLERANCE_SECONDS) return false
  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex')
  return signatures.some(sig => { try { return constantTimeEquals(expected, sig) } catch { return false } })
}

export type StripeAssessment = { ok: true; orgId: string; plan: StripePlan } | { ok: false; reason: string }

/** Decide from Stripe's own record of the session (never the webhook body) whether a plan may be granted. */
export function assessStripeSession(session: StripeCheckoutSession, expectedId: string): StripeAssessment {
  if (!session || session.id !== expectedId) return { ok: false, reason: 'Session does not match the event' }
  if (session.payment_status !== 'paid') return { ok: false, reason: `Payment status is ${String(session.payment_status)}` }
  const plan = session.metadata?.plan
  const orgId = session.metadata?.org_id
  if (plan !== 'pro' && plan !== 'enterprise') return { ok: false, reason: 'Verified session names no plan' }
  if (typeof orgId !== 'string' || !orgId) return { ok: false, reason: 'Verified session names no organization' }
  const currency = typeof session.currency === 'string' ? session.currency.toUpperCase() : ''
  const price = stripePrices(plan)[currency]
  if (price === undefined) return { ok: false, reason: `No ${plan} price is configured in ${currency || 'an unknown currency'}` }
  if (!(Number(session.amount_total) >= price)) return { ok: false, reason: `Amount ${String(session.amount_total)} is below the ${plan} price` }
  return { ok: true, orgId, plan }
}

export interface StripeWebhookEvent {
  id?: string
  type?: string
  data?: { object?: StripeCheckoutSession | Record<string, unknown> }
}

/** Events that may carry a paid session. Assessment still decides whether it is actually paid. */
export function isCheckoutPaidEvent(event: StripeWebhookEvent): boolean {
  return event?.type === 'checkout.session.completed' || event?.type === 'checkout.session.async_payment_succeeded'
}
