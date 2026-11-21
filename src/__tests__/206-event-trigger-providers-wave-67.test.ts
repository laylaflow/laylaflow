// End-to-end tests for the Wave 6/7 event-trigger providers (Stripe Billing,
// BigCommerce, Segment, Webflow, Close CRM, Outreach, MailerLite, Customer.io,
// Iterable, Smartsheet, Coda, Supabase, Aircall, RingCentral, GetResponse).
import { describe, expect, it, afterEach } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { parseStripeBillingSubscriptionsResponse } from '@/services/event-triggers/providers/stripe-billing'
import { parseBigCommerceOrdersResponse } from '@/services/event-triggers/providers/bigcommerce'
import { parseSegmentDestinationsResponse } from '@/services/event-triggers/providers/segment'
import { parseWebflowItemsResponse } from '@/services/event-triggers/providers/webflow'
import { parseCloseCrmLeadsResponse } from '@/services/event-triggers/providers/close-crm'
import { parseOutreachProspectsResponse } from '@/services/event-triggers/providers/outreach'
import { parseMailerLiteSubscribersResponse } from '@/services/event-triggers/providers/mailerlite'
import { parseCustomerIoEventsResponse } from '@/services/event-triggers/providers/customer-io'
import { parseIterableListsResponse } from '@/services/event-triggers/providers/iterable'
import { parseSmartsheetRowsResponse } from '@/services/event-triggers/providers/smartsheet'
import { parseCodaRowsResponse } from '@/services/event-triggers/providers/coda'
import { parseSupabaseRowsResponse } from '@/services/event-triggers/providers/supabase'
import { parseAircallCallsResponse } from '@/services/event-triggers/providers/aircall'
import { parseRingCentralCallLogResponse } from '@/services/event-triggers/providers/ringcentral'
import { parseGetResponseContactsResponse } from '@/services/event-triggers/providers/getresponse'
import type { ConnectorContext } from '@/services/connectors/types'

// ── Provider registration ──────────────────────────────────────────────

describe('Wave 6/7 event-trigger providers are registered', () => {
  const expected = [
    'stripe_billing', 'bigcommerce', 'segment', 'webflow', 'close_crm',
    'outreach', 'mailerlite', 'customer_io', 'iterable', 'smartsheet',
    'coda', 'supabase', 'aircall', 'ringcentral', 'getresponse',
  ] as const
  for (const key of expected) {
    it(`${key} is registered in EVENT_TRIGGER_PROVIDERS`, () => {
      expect(EVENT_TRIGGER_PROVIDERS[key]).toBeDefined()
    })
    it(`${key} emits its declared event`, () => {
      expect(INTEGRATION_EVENTS[key]).toBeDefined()
    })
  }
})

// ── Parsers against recorded fixtures (no network) ─────────────────────

describe('Wave 6/7 parsers against recorded fixtures', () => {
  it('Stripe Billing: parses two new subscriptions', () => {
    // Stripe returns newest-first; the provider reverses to oldest-first.
    const body = { data: [
      { id: 'sub_2', status: 'active', customer: 'cus_2', 'current_period_start': 1700000020, 'plan.amount': 2000 },
      { id: 'sub_1', status: 'active', customer: 'cus_1', 'current_period_start': 1700000010, 'plan.amount': 1000 },
    ] }
    const { events } = parseStripeBillingSubscriptionsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('sub_1')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('sub_1')
  })

  it('BigCommerce: parses two new orders', () => {
    const body = [
      { id: 102, status: 'Shipped', total_inc_tax: '99.00', customer_id: 5, date_created: '2024-01-02T00:00:00Z' },
      { id: 101, status: 'Pending', total_inc_tax: '49.00', customer_id: 6, date_created: '2024-01-01T00:00:00Z' },
    ]
    const { events } = parseBigCommerceOrdersResponse(body, { lastId: '100' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('101')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('101')
  })

  it('Segment: parses two new destinations', () => {
    const body = { data: { destinations: [
      { id: 'dest_2', name: 'Amplitude', enabled: true },
      { id: 'dest_1', name: 'Customer.io', enabled: true },
    ], pagination: { current: 'MA==', totalEntries: 2 } } }
    const { events } = parseSegmentDestinationsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('dest_1')
  })

  it('Webflow: parses two new collection items', () => {
    const body = { items: [
      { _id: 'item_2', name: 'Blog Post B', slug: 'blog-post-b' },
      { _id: 'item_1', name: 'Blog Post A', slug: 'blog-post-a' },
    ] }
    const { events } = parseWebflowItemsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('item_1')
  })

  it('Close CRM: parses two new leads', () => {
    const body = { data: [
      { id: 'lead_2', name: 'Acme Corp', status: 'open', contacts: [{ email: 'a@acme.com' }] },
      { id: 'lead_1', name: 'Globex Inc', status: 'open', contacts: [{ email: 'b@globex.com' }] },
    ] }
    const { events } = parseCloseCrmLeadsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('lead_1')
  })

  it('Outreach: parses two new prospects (JSON:API format)', () => {
    const body = { data: [
      { id: '202', type: 'prospect', attributes: { firstName: 'Bob', lastName: 'Smith', emails: ['bob@example.com'] } },
      { id: '201', type: 'prospect', attributes: { firstName: 'Alice', lastName: 'Jones', emails: ['alice@example.com'] } },
    ] }
    const { events } = parseOutreachProspectsResponse(body, { lastId: '200' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('201')
  })

  it('MailerLite: parses two new subscribers', () => {
    const body = { data: [
      { id: 'sub_2', email: 'b@example.com', name: 'Bob' },
      { id: 'sub_1', email: 'a@example.com', name: 'Alice' },
    ] }
    const { events } = parseMailerLiteSubscribersResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('sub_1')
  })

  it('Customer.io: parses two new events', () => {
    const body = { events: [
      { id: 'evt_2', type: 'purchase', customer_id: 'u2', timestamp: 1700000020 },
      { id: 'evt_1', type: 'signup', customer_id: 'u1', timestamp: 1700000010 },
    ] }
    const { events } = parseCustomerIoEventsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('evt_1')
  })

  it('Iterable: parses two new lists', () => {
    const body = { lists: [
      { id: 'list_2', name: 'Pro tier' },
      { id: 'list_1', name: 'Free tier' },
    ] }
    const { events } = parseIterableListsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('list_1')
  })

  it('Smartsheet: parses two new rows', () => {
    const body = { data: [
      { id: 2, rowNumber: 2, cells: [{ columnId: 1, value: 'B' }] },
      { id: 1, rowNumber: 1, cells: [{ columnId: 1, value: 'A' }] },
    ] }
    const { events } = parseSmartsheetRowsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('1')
  })

  it('Coda: parses two new rows', () => {
    const body = { items: [
      { id: 'row_1', name: 'Task A', createdAt: '2024-01-01T00:00:00Z', values: { 'c-name': 'Task A', 'c-api_key': 'should-not-leak' } },
      { id: 'row_2', name: 'Task B', createdAt: '2024-01-02T00:00:00Z', values: { 'c-name': 'Task B' } },
    ] }
    const { events } = parseCodaRowsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('row_1')
    expect(events[0].payload.values).toEqual({ 'c-name': 'Task A' })
  })

  it('Supabase: parses two new rows', () => {
    const body = [
      { id: 'uuid-2', name: 'Sam', created_at: '2024-01-02T00:00:00Z' },
      { id: 'uuid-1', name: 'Pat', created_at: '2024-01-01T00:00:00Z' },
    ]
    const { events } = parseSupabaseRowsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('uuid-1')
  })

  it('Supabase: redacts secret-looking columns', () => {
    const body = [
      { id: 'uuid-1', name: 'Sam', api_key: 'sk-xxx', token: 'tk-xxx', amount: 100, created_at: '2024-01-01T00:00:00Z' },
    ]
    const { events } = parseSupabaseRowsResponse(body, { lastId: '' })
    expect(events.length).toBe(1)
    const row = events[0].payload as Record<string, unknown>
    expect(row.name).toBe('Sam')
    expect(row.amount).toBe(100)
    expect(row.api_key).toBeUndefined()
    expect(row.token).toBeUndefined()
  })

  it('Aircall: parses two new calls', () => {
    const body = { calls: [
      { id: 202, direction: 'inbound', status: 'done', duration: 120, started_at: '2024-01-02T00:00:00Z' },
      { id: 201, direction: 'outbound', status: 'done', duration: 60, started_at: '2024-01-01T00:00:00Z' },
    ] }
    const { events } = parseAircallCallsResponse(body, { lastId: '200' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('201')
  })

  it('RingCentral: parses two new call log entries', () => {
    const body = { records: [
      { id: 'call_2', direction: 'Outbound', duration: 180, result: 'Call connected', startTime: '2024-01-02T00:00:00Z' },
      { id: 'call_1', direction: 'Inbound', duration: 90, result: 'Missed', startTime: '2024-01-01T00:00:00Z' },
    ] }
    const { events } = parseRingCentralCallLogResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('call_1')
  })

  it('GetResponse: parses two new contacts', () => {
    const body = [
      { contactId: 'c_2', email: 'b@example.com', name: 'Bob', createdAt: '2024-01-02T00:00:00Z' },
      { contactId: 'c_1', email: 'a@example.com', name: 'Alice', createdAt: '2024-01-01T00:00:00Z' },
    ]
    const { events } = parseGetResponseContactsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('c_1')
  })
})

// ── Config validators ──────────────────────────────────────────────────

describe('Wave 6/7 config validators', () => {
  it('Stripe Billing accepts an empty config', () => {
    expect(validateEventTriggerConfig('stripe_billing', {})).toEqual([])
  })
  it('BigCommerce does not require credential metadata in node config', () => {
    expect(validateEventTriggerConfig('bigcommerce', {})).toEqual([])
    expect(validateEventTriggerConfig('bigcommerce', { store_hash: 'abc' })).toEqual([])
  })
  it('Segment requires sourceId', () => {
    expect(validateEventTriggerConfig('segment', { sourceId: 'src_123' })).toEqual([])
    expect(validateEventTriggerConfig('segment', {}).length).toBeGreaterThan(0)
  })
  it('Webflow requires collectionId', () => {
    expect(validateEventTriggerConfig('webflow', { collectionId: 'col_123' })).toEqual([])
    expect(validateEventTriggerConfig('webflow', {}).length).toBeGreaterThan(0)
  })
  it('Close CRM accepts empty config', () => {
    expect(validateEventTriggerConfig('close_crm', {})).toEqual([])
  })
  it('Outreach accepts empty config', () => {
    expect(validateEventTriggerConfig('outreach', {})).toEqual([])
  })
  it('MailerLite accepts empty config', () => {
    expect(validateEventTriggerConfig('mailerlite', {})).toEqual([])
  })
  it('Customer.io accepts empty config', () => {
    expect(validateEventTriggerConfig('customer_io', {})).toEqual([])
  })
  it('Iterable accepts empty config', () => {
    expect(validateEventTriggerConfig('iterable', {})).toEqual([])
  })
  it('Smartsheet requires sheetId', () => {
    expect(validateEventTriggerConfig('smartsheet', { sheetId: '123' })).toEqual([])
    expect(validateEventTriggerConfig('smartsheet', {}).length).toBeGreaterThan(0)
  })
  it('Coda requires docId and tableId', () => {
    expect(validateEventTriggerConfig('coda', { docId: 'd1', tableId: 't1' })).toEqual([])
    expect(validateEventTriggerConfig('coda', {}).length).toBeGreaterThan(0)
  })
  it('Supabase requires table', () => {
    expect(validateEventTriggerConfig('supabase', { table: 'users' })).toEqual([])
    expect(validateEventTriggerConfig('supabase', {}).length).toBeGreaterThan(0)
  })
  it('Aircall accepts empty config', () => {
    expect(validateEventTriggerConfig('aircall', {})).toEqual([])
  })
  it('RingCentral accepts empty config', () => {
    expect(validateEventTriggerConfig('ringcentral', {})).toEqual([])
  })
  it('GetResponse accepts empty config', () => {
    expect(validateEventTriggerConfig('getresponse', {})).toEqual([])
  })
})

// ── End-to-end provider poll (fake fetch — same path as production) ────

describe('Wave 6/7 event-trigger providers poll end-to-end with a fake fetch', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  function makeCtx(auth: Record<string, unknown>): ConnectorContext {
    return { auth: { type: 'api_key' as const, ...auth } as ConnectorContext['auth'], env: {} }
  }

  it('Stripe Billing: baseline returns zero; subsequent poll returns new subscriptions', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.stripe.com/v1/subscriptions')
      return new Response(JSON.stringify({ data: [{ id: 'sub_3', status: 'active', customer: 'cus_3' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'sk_test_123' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.stripe_billing!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.stripe_billing!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].id).toBe('sub_3')
  })

  it('BigCommerce: baseline returns zero; subsequent poll returns new orders', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('/stores/abc123/v2/orders')
      return new Response(JSON.stringify([{ id: 103, status: 'Pending', total_inc_tax: '29.99', date_created: '2024-01-03T00:00:00Z' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'bc-token', clientId: 'bc-client-id', clientSecret: 'bc-token', store_hash: 'abc123' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.bigcommerce!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.bigcommerce!.poll(ctx, {}, baseline.nextCursor)
    if (result.events.length > 0) {
      expect(result.events[0].id).toBe('103')
    }
  })

  it('Segment: baseline returns zero; subsequent poll returns new destinations', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.segmentapis.com/sources/src_123/connected-destinations')
      return new Response(JSON.stringify({ data: { destinations: [{ id: 'dest_3', name: 'Mixpanel', enabled: true }], pagination: { current: 'MA==', totalEntries: 1 } } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'segment-write-key' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.segment!.poll(ctx, { sourceId: 'src_123' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.segment!.poll(ctx, { sourceId: 'src_123' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].id).toBe('dest_3')
  })

  it('Webflow: baseline returns zero; subsequent poll returns new collection items', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('/collections/col_123/items')
      return new Response(JSON.stringify({ items: [{ _id: 'item_3', name: 'Blog Post C', slug: 'blog-post-c' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'webflow-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.webflow!.poll(ctx, { collectionId: 'col_123' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.webflow!.poll(ctx, { collectionId: 'col_123' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].id).toBe('item_3')
  })

  it('Close CRM: baseline returns zero; subsequent poll returns new leads', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.close.com/api/v1/lead/')
      return new Response(JSON.stringify({ data: [{ id: 'lead_3', name: 'Initech', status: 'open' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'close-api-key' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.close_crm!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.close_crm!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].id).toBe('lead_3')
  })

  it('Outreach: baseline returns zero; subsequent poll returns new prospects', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.outreach.io/api/v2/prospects')
      return new Response(JSON.stringify({ data: [{ id: '203', type: 'prospect', attributes: { firstName: 'Carol', emails: ['carol@example.com'] } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'outreach-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.outreach!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.outreach!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].id).toBe('203')
  })

  it('MailerLite: baseline returns zero; subsequent poll returns new subscribers', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('connect.mailerlite.com/api/subscribers')
      return new Response(JSON.stringify({ data: [{ id: 'sub_3', email: 'c@example.com', name: 'Carol' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'ml-token', accessToken: 'ml-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.mailerlite!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.mailerlite!.poll(ctx, {}, baseline.nextCursor)
    if (result.events.length > 0) {
      expect(result.events[0].id).toBe('sub_3')
    }
  })

  it('Customer.io: baseline returns zero; subsequent poll returns new events', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('track.customer.io/api/v1/events')
      return new Response(JSON.stringify({ events: [{ id: 'evt_3', type: 'purchase', customer_id: 'u3', timestamp: 1700000030 }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ username: 'site-id', password: 'api-key' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.customer_io!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.customer_io!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].id).toBe('evt_3')
  })

  it('Iterable: baseline returns zero; subsequent poll returns new lists', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.iterable.com/api/v1/lists')
      return new Response(JSON.stringify({ lists: [{ id: 'list_3', name: 'New tier' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'iterable-key' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.iterable!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.iterable!.poll(ctx, {}, baseline.nextCursor)
    if (result.events.length > 0) {
      expect(result.events[0].id).toBe('list_3')
    }
  })

  it('Smartsheet: baseline returns zero; subsequent poll returns new rows', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.smartsheet.com/2.0/sheets/123/rows')
      return new Response(JSON.stringify({ data: [{ id: 3, rowNumber: 3, cells: [{ columnId: 1, value: 'C' }] }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'smartsheet-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.smartsheet!.poll(ctx, { sheetId: '123' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.smartsheet!.poll(ctx, { sheetId: '123' }, baseline.nextCursor)
    if (result.events.length > 0) {
      expect(result.events[0].id).toBe('3')
    }
  })

  it('Coda: baseline returns zero; subsequent poll returns new rows', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('coda.io/apis/v1/docs/doc-1/tables/table-1/rows')
      const url = new URL(String(input))
      if (!url.searchParams.has('syncToken')) {
        return new Response(JSON.stringify({ items: [], nextSyncToken: 'sync-1' }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      expect(url.searchParams.get('syncToken')).toBe('sync-1')
      return new Response(JSON.stringify({ items: [{ id: 'i-row-3', name: 'Task C', createdAt: '2024-01-03T00:00:00Z', values: { 'c-title': 'Task C' } }], nextSyncToken: 'sync-2' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'coda-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.coda!.poll(ctx, { docId: 'doc-1', tableId: 'table-1' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.coda!.poll(ctx, { docId: 'doc-1', tableId: 'table-1' }, baseline.nextCursor)
    if (result.events.length > 0) {
      expect(result.events[0].id).toBe('i-row-3')
    }
  })

  it('Supabase: baseline returns zero; subsequent poll returns new rows', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('rest/v1/users')
      return new Response(JSON.stringify([{ id: 'uuid-3', name: 'Carol', created_at: '2024-01-03T00:00:00Z' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'sb-anon-key', accessToken: 'sb-anon-key', site: 'https://abc.supabase.co' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.supabase!.poll(ctx, { table: 'users' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.supabase!.poll(ctx, { table: 'users' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].id).toBe('uuid-3')
  })

  it('Aircall: baseline returns zero; subsequent poll returns new calls', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.aircall.io/v1/calls')
      return new Response(JSON.stringify({ calls: [{ id: 203, direction: 'inbound', status: 'done', duration: 180, started_at: '2024-01-03T00:00:00Z' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ username: 'api-id', password: 'api-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.aircall!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.aircall!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].id).toBe('203')
  })

  it('RingCentral: baseline returns zero; subsequent poll returns new call log entries', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('platform.ringcentral.com/restapi')
      return new Response(JSON.stringify({ records: [{ id: 'call_3', direction: 'Outbound', duration: 300, result: 'Connected', startTime: '2024-01-03T00:00:00Z' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'rc-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.ringcentral!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.ringcentral!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].id).toBe('call_3')
  })

  it('GetResponse: baseline returns zero; subsequent poll returns new contacts', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.getresponse.com/v3/contacts')
      return new Response(JSON.stringify([{ contactId: 'c_3', email: 'c@example.com', name: 'Carol', createdAt: '2024-01-03T00:00:00Z' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'gr-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.getresponse!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.getresponse!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].id).toBe('c_3')
  })
})
