import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import {
  createShopifyWebhookSubscription,
  deleteShopifyWebhookSubscription,
  getShopifyWebhookSubscription,
  normalizeShopifyWebhookTopic,
} from '@/services/shopify-webhook-subscriptions'

const ROOT = process.cwd()
const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function graphqlResponse(data: Record<string, unknown>) {
  return new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } })
}

describe('Shopify managed webhook subscriptions', () => {
  test('normalizes delivery topics to Shopify Admin GraphQL enums', () => {
    expect(normalizeShopifyWebhookTopic('orders/create')).toEqual({ topic: 'ORDERS_CREATE', deliveryTopic: 'orders/create' })
    expect(normalizeShopifyWebhookTopic('customers/email_marketing_consent/update')).toEqual({ topic: 'CUSTOMERS_EMAIL_MARKETING_CONSENT_UPDATE', deliveryTopic: 'customers/email_marketing_consent/update' })
    expect(() => normalizeShopifyWebhookTopic('*')).toThrow()
    expect(() => normalizeShopifyWebhookTopic('PRODUCTS_UPDATE')).toThrow()
  })

  test('creates one HTTPS JSON subscription per topic and stores Shopify delivery header topics', async () => {
    const calls: Array<{ url: string; body: { query: string; variables: Record<string, unknown> }; token: string | null }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        body: JSON.parse(String(init?.body)),
        token: new Headers(init?.headers).get('X-Shopify-Access-Token'),
      })
      const n = calls.length
      return graphqlResponse({
        webhookSubscriptionCreate: {
          webhookSubscription: { id: `gid://shopify/WebhookSubscription/${n}`, topic: n === 1 ? 'ORDERS_CREATE' : 'PRODUCTS_UPDATE', uri: 'https://laylaflow.example/api/webhooks/orders' },
          userErrors: [],
        },
      })
    }) as unknown as typeof fetch

    const result = await createShopifyWebhookSubscription(
      'shpat_test_access_token',
      'acme.myshopify.com',
      'https://laylaflow.example/api/webhooks/orders',
      ['orders/create', 'ORDERS/CREATE', 'products/update'],
    )
    expect(result).toEqual({
      id: 'gid://shopify/WebhookSubscription/1,gid://shopify/WebhookSubscription/2',
      eventTypes: ['orders/create', 'products/update'],
    })
    expect(calls).toHaveLength(2)
    expect(calls[0].url).toBe('https://acme.myshopify.com/admin/api/2026-10/graphql.json')
    expect(calls[0].token).toBe('shpat_test_access_token')
    expect(calls[0].body.variables.topic).toBe('ORDERS_CREATE')
    expect(calls[0].body.variables.webhookSubscription).toEqual({
      uri: 'https://laylaflow.example/api/webhooks/orders',
      format: 'JSON',
    })
    expect(calls[1].body.variables.topic).toBe('PRODUCTS_UPDATE')
  })

  test('compensates earlier Shopify subscriptions if a later topic fails', async () => {
    const calls: Array<{ query: string; variables: Record<string, unknown> }> = []
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      calls.push(body)
      if (calls.length === 1) {
        return graphqlResponse({ webhookSubscriptionCreate: {
          webhookSubscription: { id: 'gid://shopify/WebhookSubscription/created', uri: 'https://laylaflow.example/hooks' },
          userErrors: [],
        } })
      }
      if (calls.length === 2) {
        return graphqlResponse({ webhookSubscriptionCreate: {
          webhookSubscription: null,
          userErrors: [{ message: 'Missing write_webhooks scope' }],
        } })
      }
      return graphqlResponse({ webhookSubscriptionDelete: {
        deletedWebhookSubscriptionId: 'gid://shopify/WebhookSubscription/created',
        userErrors: [],
      } })
    }) as unknown as typeof fetch

    await expect(createShopifyWebhookSubscription(
      'shpat_test_access_token',
      'acme.myshopify.com',
      'https://laylaflow.example/hooks',
      ['orders/create', 'products/update'],
    )).rejects.toThrow('Missing write_webhooks scope')
    expect(calls).toHaveLength(3)
    expect(calls[2].query).toContain('webhookSubscriptionDelete')
    expect(calls[2].variables.id).toBe('gid://shopify/WebhookSubscription/created')
  })

  test('rejects wildcard topics, invalid shop domains, and non-HTTPS destinations before network access', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return graphqlResponse({}) }) as unknown as typeof fetch
    await expect(createShopifyWebhookSubscription('token', 'acme.myshopify.com', 'https://laylaflow.example/hooks', [])).rejects.toThrow()
    await expect(createShopifyWebhookSubscription('token', 'acme.myshopify.com', 'https://laylaflow.example/hooks', ['*'])).rejects.toThrow()
    await expect(createShopifyWebhookSubscription('token', 'evil.example', 'https://laylaflow.example/hooks', ['orders/create'])).rejects.toThrow()
    await expect(createShopifyWebhookSubscription('token', 'acme.myshopify.com', 'http://laylaflow.example/hooks', ['orders/create'])).rejects.toThrow()
    await expect(createShopifyWebhookSubscription('token', 'acme.myshopify.com', 'https://laylaflow.example/hooks', Array.from({ length: 21 }, (_, i) => `orders/topic_${i}`))).rejects.toThrow('20 Shopify webhook topics')
    expect(called).toBe(false)
  })

  test('reads the live Shopify subscription topic and destination', async () => {
    globalThis.fetch = (async () => graphqlResponse({ webhookSubscription: {
      id: 'gid://shopify/WebhookSubscription/1',
      topic: 'ORDERS_CREATE',
      uri: 'https://laylaflow.example/hooks',
    } })) as unknown as typeof fetch
    await expect(getShopifyWebhookSubscription('shpat_test_access_token', 'acme.myshopify.com', 'gid://shopify/WebhookSubscription/1')).resolves.toEqual({
      id: 'gid://shopify/WebhookSubscription/1',
      topic: 'ORDERS_CREATE',
      uri: 'https://laylaflow.example/hooks',
    })
  })

  test('reports a subscription deleted by Shopify as missing', async () => {
    globalThis.fetch = (async () => graphqlResponse({ webhookSubscription: null })) as unknown as typeof fetch
    await expect(getShopifyWebhookSubscription('shpat_test_access_token', 'acme.myshopify.com', 'gid://shopify/WebhookSubscription/missing')).resolves.toBeNull()
  })

  test('deletes every persisted Shopify subscription id', async () => {
    const deleted: string[] = []
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      deleted.push(body.variables.id)
      return graphqlResponse({ webhookSubscriptionDelete: {
        deletedWebhookSubscriptionId: body.variables.id,
        userErrors: [],
      } })
    }) as unknown as typeof fetch

    await deleteShopifyWebhookSubscription(
      'shpat_test_access_token',
      'acme.myshopify.com',
      'gid://shopify/WebhookSubscription/1,gid://shopify/WebhookSubscription/2',
    )
    expect(deleted).toEqual(['gid://shopify/WebhookSubscription/1', 'gid://shopify/WebhookSubscription/2'])
  })

  test('treats a subscription already absent in Shopify as successfully deleted', async () => {
    globalThis.fetch = (async () => graphqlResponse({ webhookSubscriptionDelete: {
      deletedWebhookSubscriptionId: null,
      userErrors: [],
    } })) as unknown as typeof fetch
    await expect(deleteShopifyWebhookSubscription('shpat_test_access_token', 'acme.myshopify.com', 'gid://shopify/WebhookSubscription/missing')).resolves.toBeUndefined()
  })

  test('treats Shopify not-found deletion user errors as already absent', async () => {
    globalThis.fetch = (async () => graphqlResponse({ webhookSubscriptionDelete: {
      deletedWebhookSubscriptionId: null,
      userErrors: [{ message: 'Webhook subscription not found' }],
    } })) as unknown as typeof fetch
    await expect(deleteShopifyWebhookSubscription('shpat_test_access_token', 'acme.myshopify.com', 'gid://shopify/WebhookSubscription/missing')).resolves.toBeUndefined()
  })

  test('workspace and API create/delete paths consume the Shopify credential and encrypted app secret', () => {
    const createRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/route.ts'), 'utf8')
    const deleteRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/route.ts'), 'utf8')
    const syncRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/sync/route.ts'), 'utf8')
    const credentialRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/credentials/[id]/route.ts'), 'utf8')
    const ui = fs.readFileSync(path.join(ROOT, 'src/components/webhooks/webhooks-page.tsx'), 'utf8')
    const migration = fs.readFileSync(path.join(ROOT, 'supabase/migrations/0129_shopify_managed_webhook_subscriptions.sql'), 'utf8')
    const validation = fs.readFileSync(path.join(ROOT, 'src/lib/validations.ts'), 'utf8')

    expect(createRoute).toContain(".eq('integration_id', 'shopify')")
    expect(createRoute).toContain('createShopifyWebhookSubscription')
    expect(createRoute).toContain("secret_encrypted: provider === 'paypal' ? null : encryptCredential({ value: secret })")
    expect(createRoute).toContain('shopify_subscription_ids: shopifySubscriptionIds')
    expect(deleteRoute).toContain('deleteShopifyWebhookSubscription')
    expect(credentialRoute).toContain('linkedShopifyEndpoints')
    expect(ui).toContain('Shopify Admin API credential')
    expect(ui).toContain('Shopify app client secret')
    expect(ui).toContain('Shopify topics (required)')
    expect(ui).toContain('Check Shopify')
    expect(syncRoute).toContain('getShopifyWebhookSubscription')
    expect(syncRoute).toContain('SHOPIFY_WEBHOOK_RECONCILIATION_MISSING')
    expect(syncRoute).toContain('SHOPIFY_WEBHOOK_RECONCILIATION_RESTORED')
    expect(syncRoute).toContain("action === 'restore'")
    expect(syncRoute).toContain('shopify_subscription_ids: subscriptionIds.join')
    expect(ui).toContain('Restore missing topics')
    expect(migration).toContain('shopify_subscription_ids')
    expect(migration).toContain('shopify_credential_id')
    expect(validation).toContain('Shopify does not support wildcard topic subscriptions')
    expect(validation).toContain('no more than 20 Shopify topics per endpoint')
  })
})
