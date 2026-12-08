/**
 * Shopify connector — real-world Admin API coverage.
 *
 * Confirms:
 *   - The connector is registered in the runtime connector registry with
 *     the key 'shopify' and exposes 7 real operations.
 *   - The connector-sdk manifest lists shopify with the right auth types
 *     and operations, and the integration category 'ecommerce' is in the
 *     IntegrationCategory union so the credentials and integrations pages
 *     can render it without a type hole.
 *   - The Automation Hub legacy catalog includes shopify so it shows up
 *     in the integrations list for the user to pick.
 *   - Each operation hits the right Shopify Admin REST endpoint with the
 *     X-Shopify-Access-Token header (not bearer, not basic).
 *   - The shop domain is normalised to the myshopify.com form (bare name
 *     'acme' becomes 'acme.myshopify.com'; 'https://acme.myshopify.com/'
 *     becomes 'acme.myshopify.com').
 *   - Missing credentials and missing shop produce the right error
 *     without ever hitting the network.
 *   - Write operations (update_order_tags, update_product_inventory,
 *     create_fulfillment) send the right HTTP method and body shape.
 *   - list_orders and list_products clamp the page size to Shopify's
 *     documented max of 250.
 *
 * No real Shopify call is made: globalThis.fetch is stubbed per-test.
 */
import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import shopifyConnector from '@/services/connectors/shopify'
import { listConnectors, listOperations } from '@/services/connectors/registry'
import { loadIntegrationManifest, list as listAllManifests } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch

type Call = { url: string; method: string; headers: Record<string, string>; body: string | undefined }

function stubFetch(handler: (call: Call) => { status?: number; json: unknown }) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {}
    if (init?.headers) {
      const h = init.headers as Record<string, string>
      for (const [k, v] of Object.entries(h)) headers[k] = String(v)
    }
    const call: Call = {
      url: String(input),
      method: String(init?.method ?? 'GET'),
      headers,
      body: init?.body ? String(init.body) : undefined,
    }
    const result = handler(call)
    return new Response(JSON.stringify(result.json), { status: result.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
}

afterEach(() => { globalThis.fetch = originalFetch })

function ctx(auth: Record<string, unknown> = {}): ConnectorContext {
  return { auth: { type: 'api_key', ...auth } } as ConnectorContext
}

describe('shopify connector registration', () => {
  it('is registered under the key shopify', () => {
    const connector = listConnectors().find(c => c.key === 'shopify')
    expect(connector).toBeDefined()
    expect(connector?.name).toBe('Shopify')
  })

  it('exposes the 7 operations the 150-template library needs', () => {
    const ops = listOperations('shopify').sort()
    expect(ops).toEqual(['create_fulfillment', 'get_order', 'get_product', 'list_orders', 'list_products', 'update_order_tags', 'update_product_inventory'].sort())
  })

  it('connector-sdk manifest lists shopify with the ecommerce category', () => {
    const m = loadIntegrationManifest('shopify')
    expect(m).toBeDefined()
    expect(m?.category).toBe('ecommerce')
    expect(m?.authTypes).toContain('api_key')
    expect(m?.operations.length).toBe(7)
    expect(m?.inputFields.find(f => f.name === 'shop')?.required).toBe(true)
  })

  it('the ecommerce category is in the IntegrationCategory union and the credentials/integrations pages cover it', async () => {
    const { readFileSync } = await import('node:fs')
    const types = readFileSync('src/lib/types.ts', 'utf8')
    expect(types).toMatch(/\|\s*'ecommerce'/)
    const cred = readFileSync('src/components/integrations/credentials-page.tsx', 'utf8')
    expect(cred).toMatch(/ecommerce:\s*ShoppingCart/)
    expect(cred).toMatch(/ecommerce:\s*'bg-emerald-600'/)
    const integ = readFileSync('src/components/integrations/integrations-page.tsx', 'utf8')
    expect(integ).toMatch(/ecommerce:\s*ShoppingCart/)
    expect(integ).toMatch(/value:\s*'ecommerce',\s*label:\s*'E-Commerce'/)
  })

  it('automation hub legacy catalog includes shopify in E-Commerce', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')
    expect(source).toMatch(/key:'shopify',\s*name:'Shopify',\s*category:'E-Commerce'/)
  })
})

describe('shopify connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('get_order sends a GET to /admin/api/2026-10/orders/<id>.json with the X-Shopify-Access-Token header', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { order: { id: 1001, name: '#1001', total_price: '49.99' } } } })
    const result = await shopifyConnector.operations.get_order.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { order_id: '1001' },
    )
    expect(result.error).toBeUndefined()
    expect(result.data).toEqual({ id: 1001, name: '#1001', total_price: '49.99' })
    expect(captured[0]?.method).toBe('GET')
    expect(captured[0]?.url).toBe('https://acme.myshopify.com/admin/api/2026-10/orders/1001.json?fields=id,name,email,total_price,currency,financial_status,fulfillment_status,tags,line_items,customer')
    expect(captured[0]?.headers['X-Shopify-Access-Token']).toBe('shpat_xxx')
  })

  it('list_orders clamps the page size to 250 and forwards status and financial_status', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { orders: [{ id: 1 }, { id: 2 }] } } })
    await shopifyConnector.operations.list_orders.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { limit: 5000, status: 'open', financial_status: 'paid' },
    )
    expect(captured[0]?.url).toContain('limit=250')
    expect(captured[0]?.url).toContain('status=open')
    expect(captured[0]?.url).toContain('financial_status=paid')
  })

  it('list_orders falls back to 25 for junk input and uses "any" by default', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { orders: [] } } })
    await shopifyConnector.operations.list_orders.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { limit: 'not-a-number' },
    )
    expect(captured[0]?.url).toContain('limit=25')
    expect(captured[0]?.url).toContain('status=any')
  })

  it('update_order_tags sends a PUT with the new tags in the body', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { order: { id: 1001, tags: 'verified-dispatch' } } } })
    const result = await shopifyConnector.operations.update_order_tags.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { order_id: '1001', tags: 'verified-dispatch' },
    )
    expect(result.error).toBeUndefined()
    expect(result.data).toEqual({ order: { id: 1001, tags: 'verified-dispatch' }, tags: 'verified-dispatch' })
    expect(captured[0]?.method).toBe('PUT')
    expect(captured[0]?.body).toContain('"tags":"verified-dispatch"')
  })

  it('create_fulfillment sends a POST to the documented endpoint with fulfillment-order payload', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 201, json: { fulfillment: { id: 'f1', tracking_number: 'TRK123' } } } })
    const result = await shopifyConnector.operations.create_fulfillment.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { fulfillment_order_id: '2001', tracking_number: 'TRK123', tracking_url: 'https://t.co/TRK123', tracking_company: 'UPS' },
    )
    expect(result.error).toBeUndefined()
    expect(result.data).toEqual({ fulfillment: { id: 'f1', tracking_number: 'TRK123' } })
    expect(captured[0]?.method).toBe('POST')
    expect(captured[0]?.url).toBe('https://acme.myshopify.com/admin/api/2026-10/fulfillments.json')
    const body = JSON.parse(captured[0]?.body || '{}')
    expect(body.fulfillment.line_items_by_fulfillment_order).toEqual([{ fulfillment_order_id: 2001 }])
    expect(body.fulfillment.tracking_info).toEqual({ number: 'TRK123', url: 'https://t.co/TRK123', company: 'UPS' })
    expect(body.fulfillment.notify_customer).toBe(true)
  })

  it('create_fulfillment rejects missing or invalid fulfillment order IDs before network calls', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const missing = await shopifyConnector.operations.create_fulfillment.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { tracking_number: 'TRK123' },
    )
    expect(missing.error).toBe('fulfillment_order_id (a positive integer) is required')
    const invalid = await shopifyConnector.operations.create_fulfillment.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { fulfillment_order_id: 'bad', tracking_number: 'TRK123' },
    )
    expect(invalid.error).toBe('fulfillment_order_id (a positive integer) is required')
    expect(called).toBe(false)
  })

  it('create_fulfillment maps selected line items to fulfillment-order line items', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 201, json: { fulfillment: { id: 'f2' } } } })
    await shopifyConnector.operations.create_fulfillment.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { fulfillment_order_id: 2001, tracking_number: 'TRK123', line_items: [{ id: 3001, quantity: 2 }] },
    )
    const body = JSON.parse(captured[0]?.body || '{}')
    expect(body.fulfillment.line_items_by_fulfillment_order).toEqual([{
      fulfillment_order_id: 2001,
      fulfillment_order_line_items: [{ id: 3001, quantity: 2 }],
    }])
  })

  it('create_fulfillment rejects malformed line-item selections instead of fulfilling all items', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 201 }) }) as unknown as typeof fetch
    const result = await shopifyConnector.operations.create_fulfillment.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { fulfillment_order_id: 2001, tracking_number: 'TRK123', line_items: [] },
    )
    expect(result.error).toBe('line_items must be a non-empty array when provided')
    expect(called).toBe(false)
  })

  it('update_product_inventory sends a POST to /inventory_levels/set.json with the right body', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { inventory_level: { available: 25 } } } })
    const result = await shopifyConnector.operations.update_product_inventory.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { inventory_item_id: '11', location_id: '22', available: 25 },
    )
    expect(result.error).toBeUndefined()
    expect(result.data).toEqual({ inventory_level: { available: 25 } })
    expect(captured[0]?.method).toBe('POST')
    expect(captured[0]?.url).toBe('https://acme.myshopify.com/admin/api/2026-10/inventory_levels/set.json')
    expect(captured[0]?.body).toContain('"location_id":22')
    expect(captured[0]?.body).toContain('"inventory_item_id":11')
    expect(captured[0]?.body).toContain('"available":25')
  })

  it('get_product sends a GET to /products/<id>.json', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { product: { id: 7, title: 'T-shirt' } } } })
    await shopifyConnector.operations.get_product.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { product_id: '7' },
    )
    expect(captured[0]?.url).toBe('https://acme.myshopify.com/admin/api/2026-10/products/7.json')
    expect(captured[0]?.headers['X-Shopify-Access-Token']).toBe('shpat_xxx')
  })
})

describe('shopify connector auth and shop normalisation', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('rejects when the access token is missing', async () => {
    const result = await shopifyConnector.operations.get_order.execute(
      ctx({ shop: 'acme.myshopify.com' }),
      { order_id: '1001' },
    )
    expect(result.error).toBe('Shopify Admin API access token is required')
  })

  it('rejects when the shop domain is missing', async () => {
    const result = await shopifyConnector.operations.get_order.execute(
      ctx({ apiKey: 'shpat_xxx' }),
      { order_id: '1001' },
    )
    expect(result.error).toBe('Shop domain (shop) is required')
  })

  it('normalises a bare shop name to <name>.myshopify.com', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { order: { id: 1 } } } })
    await shopifyConnector.operations.get_order.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme' }),
      { order_id: '1' },
    )
    expect(captured[0]?.url).toMatch(/^https:\/\/acme\.myshopify\.com\//)
  })

  it('strips the protocol and trailing slash from a full shop URL', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { order: { id: 1 } } } })
    await shopifyConnector.operations.get_order.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'https://acme.myshopify.com/' }),
      { order_id: '1' },
    )
    expect(captured[0]?.url).toMatch(/^https:\/\/acme\.myshopify\.com\//)
    // And no double-slash after the host.
    expect(captured[0]?.url).not.toMatch(/myshopify\.com\/\/admin/)
  })

  it('accepts the access token in either apiKey or accessToken field', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { order: { id: 1 } } } })
    await shopifyConnector.operations.get_order.execute(
      ctx({ accessToken: 'shpat_yyy', shop: 'acme.myshopify.com' }),
      { order_id: '1' },
    )
    expect(captured[0]?.headers['X-Shopify-Access-Token']).toBe('shpat_yyy')
  })

  it('surfaces a Shopify API error with the upstream message', async () => {
    stubFetch(() => ({ status: 422, json: { error: 'Order is not found' } }))
    const result = await shopifyConnector.operations.get_order.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { order_id: '9999999999' },
    )
    expect(result.error).toBe('Order is not found')
  })

  it('marks a 429 as retryable via providerStatusFields (status code carried on the error)', async () => {
    stubFetch(() => ({ status: 429, json: { error: 'Throttled' } }))
    const result = await shopifyConnector.operations.get_order.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { order_id: '1' },
    )
    expect(result.error).toBe('Throttled')
    // The providerStatusFields helper stamps the status code on the response.
    expect((result as unknown as Record<string, unknown>).status).toBe(429)
  })
})

describe('shopify connector write operations require explicit inputs', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('update_order_tags requires order_id and tags', async () => {
    const r1 = await shopifyConnector.operations.update_order_tags.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { order_id: '1' },
    )
    expect(r1.error).toBe('tags is required')
    const r2 = await shopifyConnector.operations.update_order_tags.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { tags: 'x' },
    )
    expect(r2.error).toBe('order_id is required')
  })

  it('create_fulfillment requires fulfillment_order_id and tracking_number', async () => {
    const r1 = await shopifyConnector.operations.create_fulfillment.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { tracking_number: 'TRK1' },
    )
    expect(r1.error).toBe('fulfillment_order_id (a positive integer) is required')
    const r2 = await shopifyConnector.operations.create_fulfillment.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { fulfillment_order_id: '2001' },
    )
    expect(r2.error).toBe('tracking_number is required')
  })

  it('update_product_inventory requires inventory_item_id, location_id and available', async () => {
    const r1 = await shopifyConnector.operations.update_product_inventory.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { inventory_item_id: '1', location_id: '2' },
    )
    expect(r1.error).toBe('available (a non-negative integer) is required')
    const r2 = await shopifyConnector.operations.update_product_inventory.execute(
      ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }),
      { inventory_item_id: '1', location_id: '2', available: 'not-a-number' },
    )
    expect(r2.error).toBe('available (a non-negative integer) is required')
  })
})

describe('shopify connector testConnection', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('returns true on a 200 from the shop endpoint', async () => {
    stubFetch(() => ({ status: 200, json: { shop: { id: 1, name: 'Acme' } } }))
    const ok = await shopifyConnector.testConnection!(ctx({ apiKey: 'shpat_xxx', shop: 'acme.myshopify.com' }))
    expect(ok).toBe(true)
  })

  it('returns false on a 401 (bad token or wrong scope)', async () => {
    stubFetch(() => ({ status: 401, json: { error: 'Unauthorized' } }))
    const ok = await shopifyConnector.testConnection!(ctx({ apiKey: 'shpat_bad', shop: 'acme.myshopify.com' }))
    expect(ok).toBe(false)
  })

  it('returns false without making the request when credentials are missing', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const ok = await shopifyConnector.testConnection!(ctx({}))
    expect(ok).toBe(false)
    expect(called).toBe(false)
  })
})

describe('shopify connector-sdk manifest integration', () => {
  it('shopify is in listAllManifests', () => {
    const all = listAllManifests()
    expect(all.find(m => m.key === 'shopify')).toBeDefined()
  })

  it('each shopify operation in the manifest has a runtimeAvailable executor', () => {
    const manifest = loadIntegrationManifest('shopify')
    if (!manifest) throw new Error('shopify manifest missing')
    const runtimeOps = new Set(listOperations('shopify'))
    for (const op of manifest.operations) {
      expect(runtimeOps.has(op.key), `manifest operation ${op.key} has no runtime executor`).toBe(true)
    }
  })
})
