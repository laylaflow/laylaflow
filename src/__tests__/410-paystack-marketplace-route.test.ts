// Route-level regression test for the Paystack webhook (POST handler).
//
// Bug fixed: the marketplace branch sat AFTER the `org_id` check. A marketplace
// purchase carries no org_id in its metadata, so every paid marketplace charge
// was answered 400 before fulfilment ran, and no license was granted.
//
// This test drives the real route with a real HMAC-SHA512 signature. Only the
// network (Paystack's verify endpoint) and the database (supabaseAdmin) are
// faked. No module is mocked, so nothing leaks into other test files.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'
import { NextRequest } from 'next/server'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { POST } from '@/app/api/v1/billing/paystack/webhook/route'
import { createFakeSupabaseFrom } from './supabase-mock'

const SECRET = 'sk_test_paystack_marketplace_route'
const LISTING_ID = '11111111-1111-4111-8111-111111111111'
const VERSION_ID = '22222222-2222-4222-8222-222222222222'
const REFERENCE = 'mkt-route-ref-1'
const AMOUNT_KOBO = 2_500_000

const marketplaceMeta = {
  type: 'marketplace_purchase',
  listingId: LISTING_ID,
  versionId: VERSION_ID,
  buyerOrgId: 'org-buyer',
  buyerUserId: 'user-1',
}

const listingRow = {
  id: LISTING_ID,
  seller_org_id: 'org-seller',
  slug: 'invoice-chaser',
  title: 'Invoice Chaser',
  pricing_model: 'one_time',
  price_ngn_kobo: AMOUNT_KOBO,
  price_usd_cents: 2000,
  platform_fee_bps: 1500,
  status: 'published',
  published_version_id: VERSION_ID,
}

const sign = (body: string) => createHmac('sha512', SECRET).update(body).digest('hex')

function webhookRequest(payload: unknown): NextRequest {
  const body = JSON.stringify(payload)
  return new NextRequest('http://localhost/api/v1/billing/paystack/webhook', {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', 'x-paystack-signature': sign(body) },
  })
}

const chargeSuccess = (metadata: Record<string, unknown>) => ({
  event: 'charge.success',
  data: { reference: REFERENCE, amount: AMOUNT_KOBO, currency: 'NGN', status: 'success', metadata },
})

// Paystack's own record of the payment, which fulfilment trusts over the webhook body.
const paystackVerifyRecord = {
  status: true,
  message: 'Verified successfully',
  data: {
    id: 7, domain: 'live', status: 'success', reference: REFERENCE,
    amount: AMOUNT_KOBO, currency: 'NGN', metadata: marketplaceMeta,
    customer: { id: 1, first_name: 'B', last_name: 'U', email: 'buyer@example.com', customer_code: 'CUS_1' },
    plan: null, requested_amount: AMOUNT_KOBO,
    created_at: new Date().toISOString(), paid_at: new Date().toISOString(),
  },
}

describe('Paystack webhook route: marketplace charge without org_id', () => {
  let savedKey: string | undefined
  let savedFetch: typeof fetch
  let savedFrom: typeof supabaseAdmin.from
  let savedRpc: typeof supabaseAdmin.rpc
  let rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>

  beforeEach(() => {
    savedKey = process.env.PAYSTACK_SECRET_KEY
    process.env.PAYSTACK_SECRET_KEY = SECRET
    rpcCalls = []

    savedFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request) => {
      if (String(input).includes('api.paystack.co/transaction/verify/')) {
        return new Response(JSON.stringify(paystackVerifyRecord), { status: 200 })
      }
      throw new Error(`unexpected fetch in route test: ${String(input)}`)
    }) as unknown as typeof fetch

    savedFrom = supabaseAdmin.from
    const fakeFrom = createFakeSupabaseFrom({
      [TABLES.workflow_marketplace_listings]: [listingRow],
      paystack_webhook_events: [],
      [TABLES.organizations]: [],
    })
    supabaseAdmin.from = fakeFrom as unknown as typeof supabaseAdmin.from

    savedRpc = supabaseAdmin.rpc
    supabaseAdmin.rpc = (async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args })
      if (fn === 'record_marketplace_purchase') {
        return { data: { granted: true, purchase: { id: 'purchase-1' } }, error: null }
      }
      return { data: null, error: null }
    }) as unknown as typeof supabaseAdmin.rpc
  })

  afterEach(() => {
    if (savedKey === undefined) delete process.env.PAYSTACK_SECRET_KEY
    else process.env.PAYSTACK_SECRET_KEY = savedKey
    globalThis.fetch = savedFetch
    supabaseAdmin.from = savedFrom
    supabaseAdmin.rpc = savedRpc
  })

  test('a paid marketplace charge is fulfilled and answered 200, not 400', async () => {
    const res = await POST(webhookRequest(chargeSuccess(marketplaceMeta)))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({ success: true, granted: true })
    const purchase = rpcCalls.find(c => c.fn === 'record_marketplace_purchase')
    expect(purchase).toBeDefined()
    expect(purchase!.args).toMatchObject({
      p_listing_id: LISTING_ID,
      p_buyer_org_id: 'org-buyer',
      p_payment_provider: 'paystack',
      p_provider_reference: REFERENCE,
      p_gross_amount: AMOUNT_KOBO,
      p_currency: 'NGN',
    })
  })

  test('a plan charge without org_id is still refused with 400 (plan path unchanged)', async () => {
    const res = await POST(webhookRequest({
      event: 'charge.success',
      data: { reference: 'plan-ref-1', amount: 2000, currency: 'NGN', status: 'success', metadata: { plan: 'pro' } },
    }))
    expect(res.status).toBe(400)
    expect(rpcCalls.find(c => c.fn === 'record_marketplace_purchase')).toBeUndefined()
  })

  test('a marketplace charge with a bad signature is refused with 401 and not fulfilled', async () => {
    const body = JSON.stringify(chargeSuccess(marketplaceMeta))
    const req = new NextRequest('http://localhost/api/v1/billing/paystack/webhook', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json', 'x-paystack-signature': 'deadbeef' },
    })
    const res = await POST(req)
    expect(res.status).toBe(401)
    expect(rpcCalls.find(c => c.fn === 'record_marketplace_purchase')).toBeUndefined()
  })
})
