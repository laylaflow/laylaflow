// Marketplace checkout, fulfillment, refund clawback and install integration
// tests (services/marketplace-fulfillment.ts, services/marketplace-install.ts).
//
// The rules under test:
//  - A license is granted ONLY from the provider's own verified record, with
//    the amount equal to the listing price; webhook bodies never grant.
//  - A retried webhook cannot double-grant or double-credit (the RPC layer is
//    the idempotency backstop; here the call-through is verified).
//  - A refund revokes the license and posts the clawback; the plan refund
//    flow never sees a marketplace refund.
//  - Install: cross-tenant refusals (403), checksum integrity (409), plan
//    limit (402), data store provisioning, the setup checklist, and
//    idempotent re-install into the same project.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { supabaseAdmin } from '@/lib/db'
import type { PaystackWebhookEvent } from '@/services/billing-paystack'
import {
  fulfillMarketplacePaystack,
  fulfillMarketplaceStripeSession,
  revokeMarketplaceByProviderRefs,
  startMarketplaceCheckout,
  type MarketplaceListingRow,
} from '@/services/marketplace-fulfillment'
import { installMarketplacePurchase } from '@/services/marketplace-install'
import { marketplaceChecksum } from '@/services/marketplace-publisher'

const listing: MarketplaceListingRow = {
  id: '11111111-1111-4111-8111-111111111111',
  seller_org_id: 'org-seller',
  slug: 'invoice-chaser',
  title: 'Invoice Chaser',
  pricing_model: 'one_time',
  price_ngn_kobo: 2_500_000,
  price_usd_cents: 2000,
  platform_fee_bps: 1500,
  status: 'published',
  published_version_id: '22222222-2222-4222-8222-222222222222',
}

const verifiedPaystackRecord = (amount: number, metadata: Record<string, unknown>) => ({
  status: true,
  message: 'Verified successfully',
  data: {
    id: 7, domain: 'live', status: 'success' as const, reference: 'mkt-ref-1',
    amount, currency: 'NGN',
    customer: { id: 1, first_name: 'B', last_name: 'U', email: 'buyer@example.com', customer_code: 'CUS_1' },
    plan: null, requested_amount: amount, created_at: new Date().toISOString(), paid_at: new Date().toISOString(),
    metadata,
  },
})

const marketplaceMeta = {
  type: 'marketplace_purchase',
  listingId: listing.id,
  versionId: listing.published_version_id!,
  buyerOrgId: 'org-buyer',
  buyerUserId: 'user-1',
}


const paystackEvent = (amount: number, metadata: Record<string, unknown>): PaystackWebhookEvent =>
  ({ event: 'charge.success', data: { reference: 'mkt-ref-1', amount, currency: 'NGN', customer: { customer_code: 'c', email: 'x' }, created_at: '', paid_at: '', metadata } } as unknown as PaystackWebhookEvent)

describe('Paystack marketplace fulfillment', () => {
  test('the verified record grants the license; the webhook body is only a routing hint', async () => {
    const calls: Array<Record<string, unknown>> = []
    const outcome = await fulfillMarketplacePaystack(
      paystackEvent(99, { type: 'marketplace_purchase', listingId: 'EVIL', buyerOrgId: 'EVIL' }),
      {
        verifyPaystackTransaction: (async () => verifiedPaystackRecord(2_500_000, marketplaceMeta)) as never,
        loadListing: (async () => listing) as never,
        recordPurchase: (async (input: Record<string, unknown>) => { calls.push(input); return { purchase: { id: 'p1', status: 'completed', seller_org_id: 'org-seller', currency: 'NGN', creator_net_amount: 2125000 }, granted: true, alreadyLicensed: false } }) as never,
      },
    )
    expect(outcome).toEqual({ handled: true, granted: true })
    expect(calls).toHaveLength(1)
    // The listing and buyer come from the VERIFIED record, not the body.
    expect(calls[0].listingId).toBe(listing.id)
    expect(calls[0].buyerOrgId).toBe('org-buyer')
    expect(calls[0].gross).toBe(2_500_000)
  })

  test('a paid amount below the listing price never grants', async () => {
    const outcome = await fulfillMarketplacePaystack(
      paystackEvent(2_500_000, marketplaceMeta),
      {
        verifyPaystackTransaction: (async () => verifiedPaystackRecord(1_000_000, marketplaceMeta)) as never,
        loadListing: (async () => listing) as never,
        recordPurchase: (async () => { throw new Error('must not be called') }) as never,
      },
    )
    expect(outcome).toEqual({ handled: true, granted: false, reason: expect.stringContaining('does not match') })
  })

  test('a payment Paystack does not mark successful never grants', async () => {
    const failed = await fulfillMarketplacePaystack(
      paystackEvent(2_500_000, marketplaceMeta),
      {
        verifyPaystackTransaction: (async () => ({ ...verifiedPaystackRecord(2_500_000, marketplaceMeta), data: { ...verifiedPaystackRecord(2_500_000, marketplaceMeta).data, status: 'failed' as const } })) as never,
        loadListing: (async () => listing) as never,
        recordPurchase: (async () => { throw new Error('must not be called') }) as never,
      },
    )
    expect(failed).toEqual({ handled: true, granted: false, reason: expect.stringContaining('status') })
  })

  test('a delivery that names no marketplace purchase is not handled at all', async () => {
    const outcome = await fulfillMarketplacePaystack(
      paystackEvent(2000, { org_id: 'org-1', plan: 'pro' }),
      { verifyPaystackTransaction: (async () => { throw new Error('must not be called') }) as never },
    )
    expect(outcome.handled).toBe(false)
  })
})

describe('Stripe marketplace fulfillment', () => {
  test('a paid session with the right amount grants with the payment intent attached', async () => {
    const calls: Array<Record<string, unknown>> = []
    const outcome = await fulfillMarketplaceStripeSession(
      { id: 'cs_1', payment_status: 'paid', currency: 'usd', amount_total: 2000, client_reference_id: 'mkt-ref-2', payment_intent: 'pi_9', metadata: marketplaceMeta },
      { loadListing: (async () => listing) as never, recordPurchase: (async (input: Record<string, unknown>) => { calls.push(input); return { purchase: { id: 'p2', status: 'completed', seller_org_id: 'org-seller', currency: 'USD', creator_net_amount: 1700 }, granted: true, alreadyLicensed: false } }) as never },
    )
    expect(outcome).toEqual({ handled: true, granted: true })
    expect(calls[0]).toMatchObject({ provider: 'stripe', reference: 'mkt-ref-2', intent: 'pi_9', gross: 2000, currency: 'USD' })
  })

  test('an amount that does not match the USD price is refused', async () => {
    const outcome = await fulfillMarketplaceStripeSession(
      { id: 'cs_1', payment_status: 'paid', currency: 'usd', amount_total: 1, client_reference_id: 'mkt-ref-2', metadata: marketplaceMeta },
      { loadListing: (async () => listing) as never, recordPurchase: (async () => { throw new Error('must not be called') }) as never },
    )
    expect(outcome.granted).toBe(false)
  })

  test('an unpaid session is refused', async () => {
    const outcome = await fulfillMarketplaceStripeSession(
      { id: 'cs_1', payment_status: 'unpaid', currency: 'usd', amount_total: 2000, metadata: marketplaceMeta },
      { recordPurchase: (async () => { throw new Error('must not be called') }) as never },
    )
    expect(outcome).toEqual({ handled: true, granted: false, reason: expect.stringContaining('unpaid') })
  })
})

describe('refund clawback', () => {
  const savedFrom = (supabaseAdmin as unknown as { from: unknown }).from
  const savedRpc = (supabaseAdmin as unknown as { rpc: unknown }).rpc

  test('a refund naming a marketplace purchase revokes exactly that license', async () => {
    let revokeArgs: unknown = null
    ;(supabaseAdmin as unknown as { from: unknown }).from = (table: string) => {
      if (table === 'marketplace_purchases') {
        const builder = {
          select: () => builder, eq: () => builder, or: () => builder, limit: () => builder,
          maybeSingle: async () => ({ data: { id: 'p1', provider_reference: 'mkt-ref-1' }, error: null }),
        }
        return builder
      }
      throw new Error(`unexpected table ${table}`)
    }
    ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = (async (name: string, args: Record<string, unknown>) => {
      if (name === 'revoke_marketplace_purchase') { revokeArgs = args; return { data: { purchase: { id: 'p1' }, revoked: true }, error: null } }
      throw new Error(`unexpected rpc ${name}`)
    }) as never
    try {
      const outcome = await revokeMarketplaceByProviderRefs('paystack', ['mkt-ref-1'])
      expect(outcome).toEqual({ handled: true, revoked: true })
      expect(revokeArgs).toMatchObject({ p_provider_reference: 'mkt-ref-1' })
    } finally {
      ;(supabaseAdmin as unknown as { from: unknown }).from = savedFrom
      ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = savedRpc
    }
  })

  test('a refund that matches no marketplace purchase falls through to the plan flow', async () => {
    ;(supabaseAdmin as unknown as { from: unknown }).from = () => {
      const builder = {
        select: () => builder, eq: () => builder, or: () => builder, limit: () => builder,
        maybeSingle: async () => ({ data: null, error: null }),
      }
      return builder
    }
    try {
      const outcome = await revokeMarketplaceByProviderRefs('stripe', ['pi_unknown'])
      expect(outcome).toEqual({ handled: false })
    } finally {
      ;(supabaseAdmin as unknown as { from: unknown }).from = savedFrom
    }
  })
})

describe('free and paid checkout', () => {
  const savedFrom = (supabaseAdmin as unknown as { from: unknown }).from

  test('a free listing grants the license immediately and idempotently', async () => {
    const freeListing: MarketplaceListingRow = { ...listing, pricing_model: 'free', price_ngn_kobo: null, price_usd_cents: null }
    const outcome = await startMarketplaceCheckout({
      listing: freeListing, versionId: listing.published_version_id!, buyerOrgId: 'org-buyer',
      buyerUserId: 'user-1', buyerEmail: 'buyer@example.com', currency: 'NGN', appUrl: 'https://app.example',
    }, {
      recordPurchase: (async () => ({ purchase: { id: 'p-free', status: 'completed', seller_org_id: 'org-seller', currency: 'NGN', creator_net_amount: 0 }, granted: true, alreadyLicensed: false })) as never,
    })
    expect(outcome).toMatchObject({ kind: 'granted', purchaseId: 'p-free' })
  })

  test('an NGN checkout initializes Paystack and records the pending purchase under the same reference', async () => {
    const inserted: Array<Record<string, unknown>> = []
    let fetchCalls = 0
    const savedSecret = process.env.PAYSTACK_SECRET_KEY
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_marketplace-fixture'
    ;(supabaseAdmin as unknown as { from: unknown }).from = (table: string) => {
      expect(table).toBe('marketplace_purchases')
      return {
        insert: (row: Record<string, unknown>) => {
          inserted.push(row)
          return { select: () => ({ single: async () => ({ data: { id: 'p-pending' }, error: null }) }) }
        },
      }
    }
    try {
      const outcome = await startMarketplaceCheckout({
        listing, versionId: listing.published_version_id!, buyerOrgId: 'org-buyer',
        buyerUserId: 'user-1', buyerEmail: 'buyer@example.com', currency: 'NGN', appUrl: 'https://app.example',
      }, {
        newReference: () => 'mkt-fixed-ref',
        fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
          fetchCalls++
          expect(String(input)).toContain('api.paystack.co/transaction/initialize')
          const body = JSON.parse(String(init?.body))
          expect(body.amount).toBe(2_500_000)
          expect(body.currency).toBe('NGN')
          expect(body.metadata.type).toBe('marketplace_purchase')
          return new Response(JSON.stringify({ status: true, data: { authorization_url: 'https://checkout.paystack.com/abc' } }), { status: 200 })
        }) as never,
      })
      expect(outcome).toMatchObject({ kind: 'paystack', reference: 'mkt-fixed-ref' })
      expect((outcome as { authorizationUrl?: string }).authorizationUrl).toBe('https://checkout.paystack.com/abc')
      expect(inserted).toHaveLength(1)
      expect(inserted[0]).toMatchObject({ provider_reference: 'mkt-fixed-ref', status: 'pending', currency: 'NGN', gross_amount: 0 })
      expect(fetchCalls).toBe(1)
    } finally {
      ;(supabaseAdmin as unknown as { from: unknown }).from = savedFrom
      process.env.PAYSTACK_SECRET_KEY = savedSecret
    }
  })

  test('a currency the listing has no price for is refused before any provider call', async () => {
    const noUsd: MarketplaceListingRow = { ...listing, price_usd_cents: null }
    await expect(startMarketplaceCheckout({
      listing: noUsd, versionId: listing.published_version_id!, buyerOrgId: 'org-buyer',
      buyerUserId: 'user-1', buyerEmail: 'buyer@example.com', currency: 'USD', appUrl: 'https://app.example',
    })).rejects.toThrow('NO_PRICE_IN_CURRENCY')
  })
})

describe('installation', () => {
  const savedFrom = (supabaseAdmin as unknown as { from: unknown }).from
  const savedRpc = (supabaseAdmin as unknown as { rpc: unknown }).rpc

  const sanitizedDefinition = { nodes: [{ id: 'n1', type: 'action', data: {} }], edges: [], variables: [] }
  const checksum = marketplaceChecksum(sanitizedDefinition)
  const versionRow = {
    id: '22222222-2222-4222-8222-222222222222',
    listing_id: listing.id,
    sanitized_definition: sanitizedDefinition,
    required_credentials: [{ nodeRef: 'n1', nodeType: 'integration_action', provider: 'openai' }],
    required_variables: [{ name: 'SUPPORT_INBOX', isSecret: false }],
    required_data_stores: [{ name: 'chase_log' }],
    checksum_sha256: checksum,
  }

  let workflowCreated = 0
  let storesProvisioned: string[] = []
  const happyDeps = (overrides: Record<string, unknown> = {}) => ({
    checkLimit: (async () => ({ allowed: true, plan: 'pro' as const, active: 0, max: null })) as never,
    createStore: (async (_orgId: string, store: { name: string }) => { storesProvisioned.push(store.name); return { created: true } }) as never,
    createWorkflow: (async () => { workflowCreated++; return `wf-installed-${workflowCreated}` }) as never,
    ...overrides,
  })

  const stubHappyDb = (purchaseRow: Record<string, unknown>) => {
    ;(supabaseAdmin as unknown as { from: unknown }).from = (table: string) => {
      if (table === 'marketplace_purchases') {
        let updated: Record<string, unknown> | null = null
        const builder = {
          select: () => builder, eq: () => builder,
          maybeSingle: async () => ({ data: purchaseRow, error: null }),
          update: (row: Record<string, unknown>) => { updated = row; return { eq: () => ({} as unknown) } },
        }
        void updated
        return builder
      }
      if (table === 'marketplace_listing_versions') {
        const builder = {
          select: () => builder, eq: () => builder,
          maybeSingle: async () => ({ data: versionRow, error: null }),
        }
        return builder
      }
      if (table === 'workflow_marketplace_listings') {
        const builder = {
          select: () => builder, eq: () => builder,
          maybeSingle: async () => ({ data: { id: listing.id, slug: listing.slug, title: listing.title, status: 'published', install_count: 0 }, error: null }),
        }
        return builder
      }
      if (table === 'projects') {
        const builder = { select: () => builder, eq: () => ({ data: [{ id: 'proj-1' }], error: null }) }
        return builder
      }
      if (table === 'workflows') {
        const builder = {
          select: () => builder, eq: () => builder,
          maybeSingle: async () => ({ data: { settings: { marketplace: { requiredCredentials: [{ nodeRef: 'n1', provider: 'openai' }], requiredVariables: [{ name: 'SUPPORT_INBOX' }], requiredDataStores: [{ name: 'chase_log' }] } } }, error: null }),
          update: () => ({ eq: () => ({} as unknown) }),
        }
        return builder
      }
      if (table === 'data_stores') {
        const builder = {
          select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
          insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'store-1' }, error: null }) }) }),
        }
        return builder
      }
      throw new Error(`unexpected table ${table}`)
    }
    ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = (async (name: string) => {
      if (name === 'bump_workflow_marketplace_installs') return { data: 1, error: null }
      throw new Error(`unexpected rpc ${name}`)
    }) as never
  }

  test('a license belonging to another organization is refused', async () => {
    stubHappyDb({ id: 'p1', buyer_org_id: 'org-OTHER', status: 'completed', installed_workflow_id: null, installed_project_id: null })
    try {
      const outcome = await installMarketplacePurchase({ purchaseId: 'p1', orgId: 'org-buyer', userId: 'u1', projectId: 'proj-1' }, happyDeps())
      expect(outcome).toEqual({ ok: false, status: 403, message: expect.stringContaining('another organization') })
    } finally {
      ;(supabaseAdmin as unknown as { from: unknown }).from = savedFrom
      ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = savedRpc
    }
  })

  test('a refunded license can no longer be installed', async () => {
    stubHappyDb({ id: 'p1', buyer_org_id: 'org-buyer', status: 'refunded', installed_workflow_id: null, installed_project_id: null })
    try {
      const outcome = await installMarketplacePurchase({ purchaseId: 'p1', orgId: 'org-buyer', userId: 'u1', projectId: 'proj-1' }, happyDeps())
      expect(outcome).toEqual({ ok: false, status: 403, message: expect.stringContaining('refunded') })
    } finally {
      ;(supabaseAdmin as unknown as { from: unknown }).from = savedFrom
      ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = savedRpc
    }
  })

  test('an incomplete purchase is not installable', async () => {
    stubHappyDb({ id: 'p1', buyer_org_id: 'org-buyer', status: 'pending', installed_workflow_id: null, installed_project_id: null })
    try {
      const outcome = await installMarketplacePurchase({ purchaseId: 'p1', orgId: 'org-buyer', userId: 'u1', projectId: 'proj-1' }, happyDeps())
      expect(outcome).toEqual({ ok: false, status: 403, message: expect.stringContaining('not complete') })
    } finally {
      ;(supabaseAdmin as unknown as { from: unknown }).from = savedFrom
      ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = savedRpc
    }
  })

  test('a snapshot whose checksum no longer matches is refused and reported', async () => {
    stubHappyDb({ id: 'p1', buyer_org_id: 'org-buyer', status: 'completed', installed_workflow_id: null, installed_project_id: null })
    const tampered = { ...versionRow, checksum_sha256: '0'.repeat(64) }
    ;(supabaseAdmin as unknown as { from: unknown }).from = (table: string) => {
      if (table === 'marketplace_listing_versions') {
        const builder = { select: () => builder, eq: () => builder, maybeSingle: async () => ({ data: tampered, error: null }) }
        return builder
      }
      if (table === 'marketplace_purchases') {
        const builder = { select: () => builder, eq: () => builder, maybeSingle: async () => ({ data: { id: 'p1', buyer_org_id: 'org-buyer', status: 'completed', installed_workflow_id: null, installed_project_id: null }, error: null }) }
        return builder
      }
      throw new Error(`unexpected table ${table}`)
    }
    try {
      const outcome = await installMarketplacePurchase({ purchaseId: 'p1', orgId: 'org-buyer', userId: 'u1', projectId: 'proj-1' }, happyDeps())
      expect(outcome).toEqual({ ok: false, status: 409, message: expect.stringContaining('integrity') })
    } finally {
      ;(supabaseAdmin as unknown as { from: unknown }).from = savedFrom
      ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = savedRpc
    }
  })

  test('a happy install clones the snapshot, provisions stores and returns the checklist', async () => {
    workflowCreated = 0
    storesProvisioned = []
    stubHappyDb({ id: 'p1', buyer_org_id: 'org-buyer', status: 'completed', installed_workflow_id: null, installed_project_id: null })
    try {
      const outcome = await installMarketplacePurchase({ purchaseId: 'p1', orgId: 'org-buyer', userId: 'u1', projectId: 'proj-1' }, happyDeps())
      expect(outcome.ok).toBe(true)
      if (!outcome.ok) return
      expect(outcome.workflowId).toBe('wf-installed-1')
      expect(storesProvisioned).toEqual(['chase_log'])
      expect(outcome.checklist).toHaveLength(3)
      const credentialItem = outcome.checklist.find(i => i.kind === 'credential')
      expect(credentialItem).toMatchObject({ ref: 'n1', provider: 'openai', connected: false })
      const variableItem = outcome.checklist.find(i => i.kind === 'variable')
      expect(variableItem?.ref).toBe('SUPPORT_INBOX')
      const storeItem = outcome.checklist.find(i => i.kind === 'data_store')
      expect(storeItem?.connected).toBe(true)
    } finally {
      ;(supabaseAdmin as unknown as { from: unknown }).from = savedFrom
      ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = savedRpc
    }
  })

  test('re-installing the same license into the same project returns the existing workflow', async () => {
    workflowCreated = 0
    stubHappyDb({ id: 'p1', buyer_org_id: 'org-buyer', status: 'completed', installed_workflow_id: 'wf-previous', installed_project_id: 'proj-1' })
    try {
      const outcome = await installMarketplacePurchase({ purchaseId: 'p1', orgId: 'org-buyer', userId: 'u1', projectId: 'proj-1' }, happyDeps())
      expect(outcome.ok).toBe(true)
      if (!outcome.ok) return
      expect(outcome.workflowId).toBe('wf-previous')
      expect(workflowCreated).toBe(0)
    } finally {
      ;(supabaseAdmin as unknown as { from: unknown }).from = savedFrom
      ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = savedRpc
    }
  })
})

describe('wiring', () => {
  const migration = readFileSync(new URL('../../supabase/migrations/20261219100000_workflow_marketplace.sql', import.meta.url), 'utf8')
  const paystackRoute = readFileSync(new URL('../app/api/v1/billing/paystack/webhook/route.ts', import.meta.url), 'utf8')
  const stripeRoute = readFileSync(new URL('../app/api/v1/billing/stripe/webhook/route.ts', import.meta.url), 'utf8')

  test('the ledger is append-only: the service role can read but never write it', () => {
    expect(migration).toContain('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.creator_earnings_ledger FROM service_role')
    expect(migration).toContain('GRANT SELECT ON TABLE public.creator_earnings_ledger TO service_role')
    expect(migration).toContain('post_creator_earnings_entry')
  })

  test('the fulfillment RPC computes the split and is service-role only', () => {
    expect(migration).toContain('fee := (p_gross_amount * listing.platform_fee_bps) / 10000')
    expect(migration).toContain('ON CONFLICT (provider_reference) DO NOTHING')
    expect(migration).toContain('GRANT EXECUTE ON FUNCTION public.record_marketplace_purchase')
    expect(migration).toContain('REVOKE ALL ON FUNCTION public.record_marketplace_purchase')
  })

  test('one completed license per buyer per listing is enforced in the database', () => {
    expect(migration).toContain('CREATE UNIQUE INDEX IF NOT EXISTS marketplace_purchases_completed_unique')
    expect(migration).toContain('WHERE status = \'completed\'')
  })

  test('a refund revokes the license and posts the clawback exactly once', () => {
    expect(migration).toContain("'refund_clawback', -purchase.creator_net_amount")
    expect(migration).toContain("CREATE UNIQUE INDEX IF NOT EXISTS creator_earnings_sale_unique")
  })

  test('both webhook handlers route marketplace deliveries before the plan grant', () => {
    expect(paystackRoute).toContain("metadata?.type === 'marketplace_purchase'")
    expect(paystackRoute).toContain('fulfillMarketplacePaystack(payload')
    expect(paystackRoute).toContain("revokeMarketplaceByProviderRefs('paystack', parsed.lookupRefs)")
    expect(stripeRoute).toContain("session.metadata.type === 'marketplace_purchase'")
    expect(stripeRoute).toContain('fulfillMarketplaceStripeSession(session)')
    expect(stripeRoute).toContain("revokeMarketplaceByProviderRefs('stripe', parsed.lookupRefs)")
    // The marketplace branch sits BEFORE the plan assessment in the Stripe route.
    expect(stripeRoute.indexOf("session.metadata.type === 'marketplace_purchase'")).toBeLessThan(stripeRoute.indexOf('assessStripeSession(session, sessionId)'))
  })

  test('RLS denies browsers on every marketplace table', () => {
    expect(migration.match(/REVOKE ALL ON TABLE public\./g)?.length).toBeGreaterThanOrEqual(6)
    expect(migration).toContain('ENABLE ROW LEVEL SECURITY')
  })
})
