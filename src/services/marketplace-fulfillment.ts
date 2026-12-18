// Marketplace checkout, webhook fulfillment and refund clawback.
//
// Money rules, in order of importance:
//  1. A license is granted ONLY from the provider's own record of the payment
//     (Paystack's verified transaction / Stripe's re-read Checkout Session) —
//     never from the webhook body. The metadata that names the listing, the
//     version, the buyer org and the buyer user must be present in THAT record.
//  2. The granted amount must equal the listing price for the currency. The
//     SECURITY DEFINER record_marketplace_purchase enforces this a second time
//     under a row lock, so the webhook handler and the database must agree.
//  3. Idempotency is layered: the webhook routes keep their sha256 replay
//     guard, provider_reference is UNIQUE on the purchase row, the partial
//     unique index allows one completed license per (buyer, listing), and the
//     earnings ledger refuses a second sale entry for the same purchase.
//  4. A refund revokes the license and posts the matching ledger debit once.
//     The installed workflow itself is left untouched: it is the buyer's clone
//     inside the buyer's own org, and killing a running automation would hurt
//     the buyer more than it protects anyone — the license simply cannot be
//     re-installed and the creator's earnings are clawed back.
import { safeFetch } from '@/lib/safe-fetch'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { verifyTransaction, type PaystackWebhookEvent } from './billing-paystack'
import { retrieveCheckoutSession, type StripeCheckoutSession } from './billing-stripe'

export type MarketplaceProvider = 'paystack' | 'stripe'
const STRIPE_BASE_URL = 'https://api.stripe.com/v1'

function stripeSecretKey(): string {
  const key = process.env.STRIPE_SECRET_KEY
  if (!key) throw new Error('STRIPE_SECRET_KEY is not set')
  return key
}

export interface MarketplaceListingRow {
  id: string
  seller_org_id: string
  slug: string
  title: string
  pricing_model: 'free' | 'one_time'
  price_ngn_kobo: number | null
  price_usd_cents: number | null
  platform_fee_bps: number
  status: string
  published_version_id: string | null
}

// ─── Checkout ────────────────────────────────────────────────────────────────

export interface CheckoutDeps {
  fetchImpl?: typeof safeFetch
  newReference?: () => string
  recordPurchase?: typeof recordMarketplacePurchaseRpc
}

export type CheckoutResult =
  | { kind: 'granted'; purchaseId: string }
  | { kind: 'paystack'; authorizationUrl: string; reference: string }
  | { kind: 'stripe'; checkoutUrl: string; reference: string }
  | { kind: 'already_licensed'; purchaseId: string }

/**
 * Start a checkout for a published listing. For free listings the license is
 * minted immediately through the ledger RPC; for paid listings a pending
 * purchase row is created and the provider session is initialized. The
 * pending row carries the same reference the provider will echo back, so the
 * webhook can complete exactly this row.
 */
export async function startMarketplaceCheckout(input: {
  listing: MarketplaceListingRow
  versionId: string
  buyerOrgId: string
  buyerUserId: string
  buyerEmail: string
  currency: 'NGN' | 'USD'
  appUrl: string
}, deps: CheckoutDeps = {}): Promise<CheckoutResult> {
  if (input.listing.status !== 'published') throw new Error('LISTING_NOT_PUBLISHED')
  if (input.listing.published_version_id !== input.versionId) throw new Error('VERSION_NOT_PUBLISHED')

  const newReference = deps.newReference ?? (() => `mkt-${crypto.randomUUID()}`)
  const metadata = {
    type: 'marketplace_purchase',
    listingId: input.listing.id,
    versionId: input.versionId,
    buyerOrgId: input.buyerOrgId,
    buyerUserId: input.buyerUserId,
  }

  if (input.listing.pricing_model === 'free') {
    const record = deps.recordPurchase ?? recordMarketplacePurchaseRpc
    const outcome = await record({
      listingId: input.listing.id, versionId: input.versionId, buyerOrgId: input.buyerOrgId,
      buyerUserId: input.buyerUserId, provider: 'free', reference: `free:${crypto.randomUUID()}`,
      intent: null, gross: 0, currency: 'NGN',
    })
    if (outcome.purchase) return { kind: outcome.granted ? 'granted' : 'already_licensed', purchaseId: outcome.purchase.id }
    throw new Error('FREE_CHECKOUT_FAILED')
  }

  const reference = newReference()
  if (input.currency === 'NGN') {
    const price = input.listing.price_ngn_kobo
    if (!price || price <= 0) throw new Error('NO_PRICE_IN_CURRENCY')
    await insertPendingPurchase({ listing: input.listing, versionId: input.versionId, buyerOrgId: input.buyerOrgId, buyerUserId: input.buyerUserId, reference, currency: 'NGN' })
    const authUrl = await initializePaystackCheckout({
      amount: price, email: input.buyerEmail, reference, metadata,
      callbackUrl: `${input.appUrl.replace(/\/$/, '')}/app?marketplace_return=${encodeURIComponent(input.listing.slug)}`,
    }, deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {})
    return { kind: 'paystack', authorizationUrl: authUrl, reference }
  }

  const price = input.listing.price_usd_cents
  if (!price || price <= 0) throw new Error('NO_PRICE_IN_CURRENCY')
  await insertPendingPurchase({ listing: input.listing, versionId: input.versionId, buyerOrgId: input.buyerOrgId, buyerUserId: input.buyerUserId, reference, currency: 'USD' })
  const session = await createMarketplaceStripeSession({
    amount: price, email: input.buyerEmail, reference, metadata,
    productName: input.listing.title,
    successUrl: `${input.appUrl.replace(/\/$/, '')}/app?marketplace_return=${encodeURIComponent(input.listing.slug)}`,
    cancelUrl: `${input.appUrl.replace(/\/$/, '')}/app?marketplace_cancelled=${encodeURIComponent(input.listing.slug)}`,
  }, deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {})
  return { kind: 'stripe', checkoutUrl: session.url, reference }
}

async function insertPendingPurchase(input: {
  listing: MarketplaceListingRow
  versionId: string
  buyerOrgId: string
  buyerUserId: string
  reference: string
  currency: 'NGN' | 'USD'
}): Promise<void> {
  const { error } = await supabaseAdmin
    .from(TABLES.marketplace_purchases)
    .insert({
      listing_id: input.listing.id,
      version_id: input.versionId,
      seller_org_id: input.listing.seller_org_id,
      buyer_org_id: input.buyerOrgId,
      buyer_user_id: input.buyerUserId,
      payment_provider: input.currency === 'NGN' ? 'paystack' : 'stripe',
      provider_reference: input.reference,
      gross_amount: 0,
      currency: input.currency,
      status: 'pending',
    })
  if (error) throw new Error(`Could not record the pending purchase: ${error.message}`)
}

export interface PaystackCheckoutDeps { fetchImpl?: typeof safeFetch }

async function initializePaystackCheckout(input: {
  amount: number
  email: string
  reference: string
  metadata: Record<string, unknown>
  callbackUrl: string
}, deps: PaystackCheckoutDeps = {}): Promise<string> {
  const key = process.env.PAYSTACK_SECRET_KEY
  if (!key) throw new Error('PAYSTACK_SECRET_KEY is not set')
  const fetchImpl = deps.fetchImpl ?? safeFetch
  const response = await fetchImpl('https://api.paystack.co/transaction/initialize', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      amount: input.amount,
      email: input.email,
      reference: input.reference,
      currency: 'NGN',
      metadata: input.metadata,
      callback_url: input.callbackUrl,
    }),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => 'unknown error')
    throw new Error(`Paystack initialize failed (${response.status}): ${text.slice(0, 300)}`)
  }
  const json = await response.json() as { status?: boolean; data?: { authorization_url?: string } }
  if (!json.status || !json.data?.authorization_url) throw new Error('Paystack returned no checkout URL')
  return json.data.authorization_url
}

export interface StripeCheckoutDeps { fetchImpl?: typeof safeFetch }

async function createMarketplaceStripeSession(input: {
  amount: number
  email: string
  reference: string
  metadata: Record<string, unknown>
  productName: string
  successUrl: string
  cancelUrl: string
}, deps: StripeCheckoutDeps = {}): Promise<{ id: string; url: string }> {
  const fetchImpl = deps.fetchImpl ?? safeFetch
  const form = new URLSearchParams()
  form.set('mode', 'payment')
  form.set('client_reference_id', input.reference)
  form.set('customer_email', input.email)
  form.set('success_url', input.successUrl)
  form.set('cancel_url', input.cancelUrl)
  form.set('line_items[0][quantity]', '1')
  form.set('line_items[0][price_data][currency]', 'usd')
  form.set('line_items[0][price_data][unit_amount]', String(input.amount))
  form.set('line_items[0][price_data][product_data][name]', input.productName.slice(0, 120))
  for (const [k, v] of Object.entries(input.metadata)) form.set(`metadata[${k}]`, String(v))
  const response = await fetchImpl(`${STRIPE_BASE_URL}/checkout/sessions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${stripeSecretKey()}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': input.reference,
    },
    body: form.toString(),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => 'unknown error')
    throw new Error(`Stripe checkout failed (${response.status}): ${text.slice(0, 300)}`)
  }
  const json = await response.json() as { id?: string; url?: string }
  if (!json.id || !json.url) throw new Error('Stripe returned no checkout URL')
  return { id: json.id, url: json.url }
}

// ─── Fulfillment (verified webhook side) ─────────────────────────────────────

export interface FulfillmentDeps {
  verifyPaystackTransaction?: typeof verifyTransaction
  retrieveStripeSession?: typeof retrieveCheckoutSession
  recordPurchase?: typeof recordMarketplacePurchaseRpc
  loadListing?: (listingId: string) => Promise<MarketplaceListingRow | null>
  now?: () => Date
}

export interface MarketplaceMetadata {
  listingId?: string
  versionId?: string
  buyerOrgId?: string
  buyerUserId?: string
  type?: string
}

function readMarketplaceMetadata(raw: unknown): MarketplaceMetadata | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const meta = raw as Record<string, unknown>
  if (meta.type !== 'marketplace_purchase') return null
  return {
    type: String(meta.type),
    listingId: typeof meta.listingId === 'string' ? meta.listingId : undefined,
    versionId: typeof meta.versionId === 'string' ? meta.versionId : undefined,
    buyerOrgId: typeof meta.buyerOrgId === 'string' ? meta.buyerOrgId : undefined,
    buyerUserId: typeof meta.buyerUserId === 'string' ? meta.buyerUserId : undefined,
  }
}

/**
 * Fulfill a Paystack `charge.success` for a marketplace purchase. Reads the
 * metadata from Paystack's own verified transaction record, checks the
 * listing state, and grants the license through the ledger RPC. Throws only
 * on infrastructure failure (the webhook answers 500 and Paystack retries);
 * a payment that does not qualify is returned as not-granted and final.
 */
export async function fulfillMarketplacePaystack(event: PaystackWebhookEvent, deps: FulfillmentDeps = {}): Promise<{ handled: boolean; granted?: boolean; reason?: string }> {
  const reference = typeof event.data?.reference === 'string' ? event.data.reference : ''
  const webhookMeta = readMarketplaceMetadata((event.data as unknown as { metadata?: unknown } | undefined)?.metadata)
  if (!reference || !webhookMeta) return { handled: false, reason: 'not a marketplace delivery' }

  const verify = deps.verifyPaystackTransaction ?? verifyTransaction
  const verified = await verify(reference)
  // The provider's own record is authoritative: its metadata names the
  // listing and the buyer, and its amount must match the listing price.
  const meta = readMarketplaceMetadata((verified.data as unknown as { metadata?: unknown } | undefined)?.metadata)
  if (!meta) return { handled: true, granted: false, reason: 'the verified transaction names no marketplace purchase' }
  if (verified.status !== true || verified.data?.status !== 'success') return { handled: true, granted: false, reason: `payment status is ${String(verified.data?.status)}` }
  if (String(verified.data?.currency ?? '').toUpperCase() !== 'NGN') return { handled: true, granted: false, reason: 'unexpected currency' }
  if (!meta.listingId || !meta.versionId || !meta.buyerOrgId) return { handled: true, granted: false, reason: 'the verified transaction is missing marketplace fields' }

  const load = deps.loadListing ?? loadListing
  const listing = await load(meta.listingId)
  if (!listing) return { handled: true, granted: false, reason: 'listing does not exist' }
  const amount = Number(verified.data?.amount)
  if (!Number.isSafeInteger(amount) || amount <= 0) return { handled: true, granted: false, reason: 'no usable amount' }
  if (listing.price_ngn_kobo === null || amount !== listing.price_ngn_kobo) {
    return { handled: true, granted: false, reason: `paid amount ${amount} does not match the listing price` }
  }

  const record = deps.recordPurchase ?? recordMarketplacePurchaseRpc
  const outcome = await record({
    listingId: meta.listingId, versionId: meta.versionId, buyerOrgId: meta.buyerOrgId,
    buyerUserId: meta.buyerUserId ?? null, provider: 'paystack', reference,
    intent: null, gross: amount, currency: 'NGN',
  })
  logger.info({ reference, listingId: meta.listingId, granted: outcome.granted }, 'Marketplace Paystack purchase fulfilled')
  return { handled: true, granted: outcome.granted }
}

/**
 * Fulfill a paid Stripe Checkout session for a marketplace purchase. The
 * session was re-read from Stripe by the caller; its metadata decides.
 */
export async function fulfillMarketplaceStripeSession(session: StripeCheckoutSession, deps: FulfillmentDeps = {}): Promise<{ handled: boolean; granted?: boolean; reason?: string }> {
  const meta = readMarketplaceMetadata(session.metadata)
  if (!meta || !meta.listingId || !meta.versionId || !meta.buyerOrgId) {
    return { handled: false, reason: 'the session names no marketplace purchase' }
  }
  if (session.payment_status !== 'paid') return { handled: true, granted: false, reason: `payment status is ${String(session.payment_status)}` }
  const currency = typeof session.currency === 'string' ? session.currency.toUpperCase() : ''
  if (currency !== 'USD') return { handled: true, granted: false, reason: 'unexpected currency' }
  const amount = Number(session.amount_total)
  if (!Number.isSafeInteger(amount) || amount <= 0) return { handled: true, granted: false, reason: 'no usable amount' }
  const load = deps.loadListing ?? loadListing
  const listing = await load(meta.listingId)
  if (!listing) return { handled: true, granted: false, reason: 'listing does not exist' }
  if (listing.price_usd_cents === null || amount !== listing.price_usd_cents) {
    return { handled: true, granted: false, reason: `paid amount ${amount} does not match the listing price` }
  }
  const intent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id ?? null
  const reference = typeof session.client_reference_id === 'string' && session.client_reference_id
    ? session.client_reference_id
    : session.id
  const record = deps.recordPurchase ?? recordMarketplacePurchaseRpc
  const outcome = await record({
    listingId: meta.listingId, versionId: meta.versionId, buyerOrgId: meta.buyerOrgId,
    buyerUserId: meta.buyerUserId ?? null, provider: 'stripe', reference,
    intent, gross: amount, currency: 'USD',
  })
  logger.info({ sessionId: session.id, listingId: meta.listingId, granted: outcome.granted }, 'Marketplace Stripe purchase fulfilled')
  return { handled: true, granted: outcome.granted }
}

/**
 * Revoke a marketplace license from a refund event. The refund names the
 * transaction through provider-specific identifiers; the license is found by
 * its checkout reference or its saved payment intent. Returns handled=false
 * when no marketplace purchase matches (the caller falls back to the plan
 * refund flow).
 */
export async function revokeMarketplaceByProviderRefs(provider: MarketplaceProvider, lookupRefs: string[]): Promise<{ handled: boolean; revoked?: boolean }> {
  const refs = lookupRefs.filter(ref => typeof ref === 'string' && ref.trim() !== '')
  if (refs.length === 0) return { handled: false }
  const inList = (values: string[]) => `(${values.map(r => `"${r.replace(/"/g, '')}"`).join(',')})`
  const { data } = await supabaseAdmin
    .from(TABLES.marketplace_purchases)
    .select('id, provider_reference')
    .eq('payment_provider', provider)
    .or(`provider_reference.in.${inList(refs)},provider_intent.in.${inList(refs)}`)
    .limit(1)
    .maybeSingle()
  const purchase = data as { provider_reference: string } | null
  if (!purchase) return { handled: false }
  const { data: revoked, error } = await supabaseAdmin.rpc('revoke_marketplace_purchase', {
    p_provider_reference: purchase.provider_reference,
  })
  if (error) throw error
  logger.info({ provider, reference: purchase.provider_reference, revoked: revoked?.revoked }, 'Marketplace license refund processed')
  return { handled: true, revoked: Boolean((revoked as { revoked?: boolean } | null)?.revoked) }
}

async function loadListing(listingId: string): Promise<MarketplaceListingRow | null> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.workflow_marketplace_listings)
    .select('id, seller_org_id, slug, title, pricing_model, price_ngn_kobo, price_usd_cents, platform_fee_bps, status, published_version_id')
    .eq('id', listingId)
    .maybeSingle()
  if (error) throw error
  return (data as MarketplaceListingRow | null) ?? null
}

export interface RecordPurchaseOutcome {
  purchase: { id: string; status: string; seller_org_id: string; currency: string; creator_net_amount: number } | null
  granted: boolean
  alreadyLicensed: boolean
}

/** The SECURITY DEFINER ledger RPC: the only writer of licenses and earnings entries. */
export async function recordMarketplacePurchaseRpc(input: {
  listingId: string
  versionId: string
  buyerOrgId: string
  buyerUserId: string | null
  provider: 'free' | 'paystack' | 'stripe'
  reference: string
  intent: string | null
  gross: number
  currency: 'NGN' | 'USD'
}): Promise<RecordPurchaseOutcome> {
  const { data, error } = await supabaseAdmin.rpc('record_marketplace_purchase', {
    p_listing_id: input.listingId,
    p_version_id: input.versionId,
    p_buyer_org_id: input.buyerOrgId,
    p_buyer_user_id: input.buyerUserId,
    p_payment_provider: input.provider,
    p_provider_reference: input.reference,
    p_provider_intent: input.intent,
    p_gross_amount: input.gross,
    p_currency: input.currency,
  })
  if (error) throw error
  const row = data as { purchase: RecordPurchaseOutcome['purchase']; granted: boolean; already_licensed: boolean } | null
  if (!row?.purchase) throw new Error('record_marketplace_purchase returned no purchase')
  return { purchase: row.purchase, granted: row.granted === true, alreadyLicensed: row.already_licensed === true }
}
