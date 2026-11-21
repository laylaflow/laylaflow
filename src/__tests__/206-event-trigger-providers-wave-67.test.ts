// End-to-end tests for the Wave 6/7 event-trigger providers (Stripe Billing,
// BigCommerce, Segment, Webflow, Close CRM, Outreach, MailerLite, Customer.io,
// Iterable, Smartsheet, Coda, Supabase, Aircall, RingCentral, GetResponse).
import { describe, expect, it, afterEach } from 'bun:test'
import { readFileSync } from 'node:fs'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { parseStripeBillingSubscriptionsResponse } from '@/services/event-triggers/providers/stripe-billing'
import { parseBigCommerceOrdersResponse } from '@/services/event-triggers/providers/bigcommerce'
import { parseSegmentDestinationsResponse } from '@/services/event-triggers/providers/segment'
import { parseWebflowItemsResponse } from '@/services/event-triggers/providers/webflow'
import { parseCloseCrmEventsResponse } from '@/services/event-triggers/providers/close-crm'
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

const read = (relativePath: string) => readFileSync(relativePath, 'utf8')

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
      { id: 'dest_1', name: 'Customer.io', enabled: true },
      { id: 'dest_2', name: 'Amplitude', enabled: true },
    ], pagination: { current: 'MA==', totalEntries: 2 } } }
    const { events } = parseSegmentDestinationsResponse(body, { seenIds: [] })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('dest_1')
  })

  it('Webflow: parses collection items and recursively redacts nested field secrets', () => {
    const body = { items: [
      { id: 'item_2', createdOn: '2024-01-02T00:00:00Z', lastUpdated: '2024-01-02T00:00:00Z', isArchived: false, isDraft: false, fieldData: { name: 'Post B', slug: 'post-b' } },
      {
        id: 'item_1',
        createdOn: '2024-01-01T00:00:00Z',
        lastUpdated: '2024-01-01T00:00:00Z',
        isArchived: false,
        isDraft: false,
        fieldData: {
          name: 'Post A',
          slug: 'post-a',
          settings: { visible: true },
          credentials: { api_key: 'must-not-leak', displayName: 'Public integration' },
        },
      },
    ] }
    const { events } = parseWebflowItemsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('item_1')
    expect(events[0].payload.name).toBe('Post A')
    expect(events[0].payload.slug).toBe('post-a')
    expect(events[0].payload.fieldData).toEqual({
      name: 'Post A',
      slug: 'post-a',
      settings: { visible: true },
      credentials: { displayName: 'Public integration' },
    })
  })

  it('Close CRM: parses lead-created event log entries oldest-first', () => {
    const body = { data: [
      { id: 'evt_2', action: 'created', object_type: 'lead', object_id: 'lead_2', date_updated: '2024-01-02T00:00:00Z' },
      { id: 'evt_1', action: 'created', object_type: 'lead', object_id: 'lead_1', date_updated: '2024-01-01T00:00:00Z' },
    ] }
    const { events } = parseCloseCrmEventsResponse(body, { watermark: '2024-01-01T00:00:00Z', seen: [] }, '2024-01-01T00:00:00Z')
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('evt_1')
    expect(events[0].payload.objectType).toBe('lead')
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

  it('Customer.io: parses workspace audit entries in ascending id order', () => {
    const body = { data: [
      { id: 1001, action: 'created', object_type: 'Segment', object_id: 'seg-1', timestamp: 1700000010 },
      { id: 1002, action: 'updated', object_type: 'Segment', object_id: 'seg-2', timestamp: 1700000020 },
    ] }
    const { events } = parseCustomerIoEventsResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('1001')
  })

  it('Iterable: parses two new lists', () => {
    const body = { lists: [
      { id: 'list_1', name: 'Free tier' },
      { id: 'list_2', name: 'Pro tier' },
    ] }
    const { events } = parseIterableListsResponse(body, { seenIds: [] })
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
      { id: 'uuid-1', name: 'Sam', api_key: 'sk-xxx', token: 'tk-xxx', amount: 100, profile: { refresh_token: 'rt-xxx', displayName: 'Sam' }, created_at: '2024-01-01T00:00:00Z' },
    ]
    const { events } = parseSupabaseRowsResponse(body, { lastId: '' })
    expect(events.length).toBe(1)
    const row = events[0].payload as Record<string, unknown>
    expect(row.name).toBe('Sam')
    expect(row.amount).toBe(100)
    expect(row.api_key).toBeUndefined()
    expect(row.token).toBeUndefined()
    expect(row.profile).toEqual({ displayName: 'Sam' })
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
      { contactId: 'c_2', email: 'b@example.com', name: 'Bob', createdOn: '2024-01-02T00:00:00+0000' },
      { contactId: 'c_1', email: 'a@example.com', name: 'Alice', createdOn: '2024-01-01T00:00:00+0000' },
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

  it('workspace exposes required config fields and accepts provider API-key credentials', () => {
    const panel = read('src/components/canvas/property-panel.tsx')
    for (const integration of ['segment', 'webflow', 'smartsheet', 'coda', 'supabase']) {
      expect(panel).toContain(`eventIntegration === '${integration}'`)
    }
    expect(panel).toContain('Segment source ID')
    expect(panel).toContain('Webflow collection ID')
    expect(panel).toContain('Smartsheet sheet ID')
    expect(panel).toContain('Coda document ID')
    expect(panel).toContain('Coda table ID')
    expect(panel).toContain('Supabase table')
    expect(panel).not.toContain("authTypes={eventIntegration === 'github' ? ['oauth2', 'bearer_token'] : ['oauth2']}")
  })

  it('Stripe Billing: baseline snapshots existing subscriptions; later polls only emit newer ones', async () => {
    let calls = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.stripe.com/v1/subscriptions')
      calls++
      const data = calls === 1
        ? [{ id: 'sub_2', status: 'active', customer: 'cus_2', created: 1700000020 }]
        : [
          { id: 'sub_3', status: 'active', customer: 'cus_3', created: 1700000030 },
          { id: 'sub_2', status: 'active', customer: 'cus_2', created: 1700000020 },
        ]
      return new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'sk_test_123' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.stripe_billing!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    expect(baseline.nextCursor).toEqual({ lastId: 'sub_2' })
    const result = await EVENT_TRIGGER_PROVIDERS.stripe_billing!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.map(event => event.id)).toEqual(['sub_3'])
  })

  it('Stripe Billing: follows starting_after pages when the cursor falls outside the first page', async () => {
    const requestedCursors: Array<string | null> = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      requestedCursors.push(url.searchParams.get('starting_after'))
      if (!url.searchParams.has('starting_after')) {
        const data = Array.from({ length: 100 }, (_, index) => ({ id: `sub_${500 - index}`, status: 'active', customer: 'cus', created: 1700000500 - index }))
        return new Response(JSON.stringify({ data, has_more: true }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      expect(url.searchParams.get('starting_after')).toBe('sub_401')
      return new Response(JSON.stringify({ data: [{ id: 'sub_400', status: 'active', customer: 'cus', created: 1700000400 }], has_more: false }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const result = await EVENT_TRIGGER_PROVIDERS.stripe_billing!.poll(makeCtx({ accessToken: 'sk_test_123' }), {}, { lastId: 'sub_400' })
    expect(requestedCursors).toEqual([null, 'sub_401'])
    expect(result.events.map(event => event.id)).toEqual(Array.from({ length: 25 }, (_, index) => `sub_${401 + index}`))
  })

  it('BigCommerce: baseline snapshots existing orders and resumes by numeric id', async () => {
    let calls = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('/stores/abc123/v2/orders')
      expect(String(input)).toContain('sort=date_created%3Adesc')
      calls++
      const rows = calls === 1
        ? [{ id: 102, status: 'Pending', date_created: '2024-01-02T00:00:00Z' }]
        : [
          { id: 102, status: 'Pending', date_created: '2024-01-02T00:00:00Z' },
          { id: 103, status: 'Pending', total_inc_tax: '29.99', date_created: '2024-01-03T00:00:00Z' },
        ]
      return new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'bc-token', clientId: 'bc-client-id', store_hash: 'abc123' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.bigcommerce!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    expect(baseline.nextCursor).toEqual({ lastId: '102' })
    const result = await EVENT_TRIGGER_PROVIDERS.bigcommerce!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.map(event => event.id)).toEqual(['103'])
  })

  it('BigCommerce: scans older order pages until the previous cursor is found', async () => {
    const requestedPages: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      const page = url.searchParams.get('page') || '1'
      requestedPages.push(page)
      const rows = page === '1'
        ? Array.from({ length: 250 }, (_, index) => ({ id: 500 - index, date_created: '2024-01-03T00:00:00Z', status: 'Pending' }))
        : [{ id: 250, date_created: '2024-01-02T00:00:00Z', status: 'Pending' }]
      return new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const result = await EVENT_TRIGGER_PROVIDERS.bigcommerce!.poll(
      makeCtx({ apiKey: 'bc-token', clientId: 'bc-client-id', store_hash: 'abc123' }),
      {},
      { lastId: '250' },
    )
    expect(requestedPages).toEqual(['1', '2'])
    expect(result.events.map(event => event.id)).toEqual(Array.from({ length: 25 }, (_, index) => String(251 + index)))
  })

  it('Segment: baseline snapshots existing destinations and later emits new ones', async () => {
    let calls = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.segmentapis.com/sources/src_123/connected-destinations')
      expect(String(input)).toContain('pagination.count=100')
      calls++
      const destinations = calls === 1
        ? [{ id: 'dest_2', name: 'Existing', enabled: true }]
        : [
          { id: 'dest_3', name: 'Mixpanel', enabled: true },
          { id: 'dest_2', name: 'Existing', enabled: true },
        ]
      return new Response(JSON.stringify({ data: { destinations, pagination: { current: 'MA==', totalEntries: destinations.length } } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'segment-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.segment!.poll(ctx, { sourceId: 'src_123' }, null)
    expect(baseline.events).toEqual([])
    expect(baseline.nextCursor).toEqual({ seenIds: ['dest_2'] })
    const result = await EVENT_TRIGGER_PROVIDERS.segment!.poll(ctx, { sourceId: 'src_123' }, baseline.nextCursor)
    expect(result.events.map(event => event.id)).toEqual(['dest_3'])
  })

  it('Segment: follows pagination cursors while taking the baseline snapshot', async () => {
    const cursors: Array<string | null> = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      cursors.push(url.searchParams.get('pagination.cursor'))
      const page = cursors.length
      const destinations = page === 1
        ? [{ id: 'dest_1', name: 'Destination One', enabled: true }]
        : [{ id: 'dest_2', name: 'Destination Two', enabled: true }]
      return new Response(JSON.stringify({
        data: {
          destinations,
          pagination: { current: page === 1 ? 'MA==' : 'MQ==', next: page === 1 ? 'MQ==' : null, totalEntries: 2 },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const baseline = await EVENT_TRIGGER_PROVIDERS.segment!.poll(makeCtx({ accessToken: 'segment-token' }), { sourceId: 'src_123' }, null)
    expect(cursors).toEqual([null, 'MQ=='])
    expect(baseline.events).toEqual([])
    expect(baseline.nextCursor).toEqual({ seenIds: ['dest_1', 'dest_2'] })
  })

  it('Webflow: baseline snapshots existing collection items and emits later additions', async () => {
    let calls = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('/v2/collections/col_123/items')
      calls++
      const items = calls === 1
        ? [{ id: 'item_2', fieldData: { name: 'Existing', slug: 'existing' }, createdOn: '2024-01-02' }]
        : [
          { id: 'item_3', fieldData: { name: 'Blog Post C', slug: 'blog-post-c' }, createdOn: '2024-01-03' },
          { id: 'item_2', fieldData: { name: 'Existing', slug: 'existing' }, createdOn: '2024-01-02' },
        ]
      return new Response(JSON.stringify({ items }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'webflow-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.webflow!.poll(ctx, { collectionId: 'col_123' }, null)
    expect(baseline.events).toEqual([])
    expect(baseline.nextCursor).toEqual({ lastId: 'item_2' })
    const result = await EVENT_TRIGGER_PROVIDERS.webflow!.poll(ctx, { collectionId: 'col_123' }, baseline.nextCursor)
    expect(result.events.map(event => event.id)).toEqual(['item_3'])
  })

  it('Close CRM: scans the five-minute event-log overlap and deduplicates ids', async () => {
    const eventTime = new Date(Date.now() - 1_000).toISOString()
    const newerEventTime = new Date().toISOString()
    let calls = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      expect(url.pathname).toBe('/api/v1/event/')
      expect(url.searchParams.get('object_type')).toBe('lead')
      expect(url.searchParams.get('action')).toBe('created')
      expect(url.searchParams.has('date_updated__gte')).toBe(true)
      calls++
      const data = calls === 1
        ? [{ id: 'evt_2', action: 'created', object_type: 'lead', object_id: 'lead_2', date_updated: eventTime }]
        : [
          { id: 'evt_3', action: 'created', object_type: 'lead', object_id: 'lead_3', date_updated: newerEventTime },
          { id: 'evt_2', action: 'created', object_type: 'lead', object_id: 'lead_2', date_updated: eventTime },
        ]
      return new Response(JSON.stringify({ data, cursor_next: null, cursor_previous: null }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const baseline = await EVENT_TRIGGER_PROVIDERS.close_crm!.poll(makeCtx({ apiKey: 'close-api-key' }), {}, null)
    expect(baseline.events).toEqual([])
    expect((baseline.nextCursor as { seen: Array<{ id: string }> }).seen.map(item => item.id)).toEqual(['evt_2'])
    const result = await EVENT_TRIGGER_PROVIDERS.close_crm!.poll(makeCtx({ apiKey: 'close-api-key' }), {}, baseline.nextCursor)
    expect(result.events.map(event => event.id)).toEqual(['evt_3'])
  })

  it('Close CRM: paginates older events without repeating the date filter', async () => {
    const recent = new Date(Date.now() - 1_000).toISOString()
    const old = new Date(Date.now() - 10 * 60_000).toISOString()
    let calls = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      calls++
      if (calls === 1) {
        expect(url.searchParams.has('date_updated__gte')).toBe(true)
        return new Response(JSON.stringify({
          data: [{ id: 'evt_recent', action: 'created', object_type: 'lead', object_id: 'lead_recent', date_updated: recent }],
          cursor_next: 'older-page',
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      expect(url.searchParams.get('_cursor')).toBe('older-page')
      expect(url.searchParams.has('date_updated__gte')).toBe(false)
      return new Response(JSON.stringify({
        data: [{ id: 'evt_old', action: 'created', object_type: 'lead', object_id: 'lead_old', date_updated: old }],
        cursor_next: null,
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const cursor = { watermark: new Date().toISOString(), seen: [] }
    const result = await EVENT_TRIGGER_PROVIDERS.close_crm!.poll(makeCtx({ apiKey: 'close-api-key' }), {}, cursor)
    expect(result.events.map(event => event.id)).toEqual(['evt_recent'])
    expect(calls).toBe(2)
  })

  it('Outreach: baseline snapshots existing prospects and emits later additions', async () => {
    let calls = 0
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toContain('api.outreach.io/api/v2/prospects')
      expect(new Headers(init?.headers).get('Content-Type')).toBe('application/vnd.api+json')
      calls++
      const data = calls === 1
        ? [{ id: '202', type: 'prospect', attributes: { firstName: 'Old' } }]
        : [
          { id: '203', type: 'prospect', attributes: { firstName: 'Carol', emails: ['carol@example.com'] } },
          { id: '202', type: 'prospect', attributes: { firstName: 'Old' } },
        ]
      return new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'outreach-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.outreach!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    expect(baseline.nextCursor).toEqual({ lastId: '202' })
    const result = await EVENT_TRIGGER_PROVIDERS.outreach!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.map(event => event.id)).toEqual(['203'])
  })

  it('MailerLite: baseline snapshots existing subscribers and emits later additions', async () => {
    let calls = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('connect.mailerlite.com/api/subscribers')
      calls++
      const data = calls === 1
        ? [{ id: 'sub_2', email: 'old@example.com', name: 'Old' }]
        : [
          { id: 'sub_3', email: 'c@example.com', name: 'Carol' },
          { id: 'sub_2', email: 'old@example.com', name: 'Old' },
        ]
      return new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'ml-token', accessToken: 'ml-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.mailerlite!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    expect(baseline.nextCursor).toEqual({ lastId: 'sub_2' })
    const result = await EVENT_TRIGGER_PROVIDERS.mailerlite!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.map(event => event.id)).toEqual(['sub_3'])
  })

  it('Customer.io: snapshots the workspace audit log and reads entries after the id cursor', async () => {
    let calls = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      expect(url.pathname).toBe('/v1/audit_logs')
      calls++
      if (calls === 1) {
        expect(url.searchParams.get('sort_order')).toBe('desc')
        return new Response(JSON.stringify({ data: [{ id: 200, action: 'created', object_type: 'Segment', object_id: 's-1', timestamp: 1700000020 }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      expect(url.searchParams.get('sort_order')).toBe('asc')
      expect(url.searchParams.get('cursor')).toBe('200')
      return new Response(JSON.stringify({ data: [{ id: 201, action: 'updated', object_type: 'Segment', object_id: 's-1', timestamp: 1700000030 }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'customer-io-app-private-key' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.customer_io!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    expect(baseline.nextCursor).toEqual({ lastId: '200' })
    const result = await EVENT_TRIGGER_PROVIDERS.customer_io!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.map(event => event.id)).toEqual(['201'])
    expect(result.events[0].payload.objectType).toBe('Segment')
  })

  it('Customer.io: uses the EU App API and captures an empty baseline watermark before the request', async () => {
    let requestStartedAt = ''
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      expect(url.origin).toBe('https://api-eu.customer.io')
      requestStartedAt = new Date().toISOString()
      await new Promise(resolve => setTimeout(resolve, 10))
      return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch

    const baseline = await EVENT_TRIGGER_PROVIDERS.customer_io!.poll(
      makeCtx({ apiKey: 'customer-io-eu-private-key', region: 'eu' }),
      {},
      null,
    )
    const watermark = (baseline.nextCursor as { startTime: string }).startTime
    expect(baseline.events).toEqual([])
    expect(watermark).toBeTruthy()
    expect(Date.parse(watermark)).toBeLessThanOrEqual(Date.parse(requestStartedAt))
  })

  it('Iterable: baseline snapshots existing lists and emits later additions', async () => {
    let calls = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.iterable.com/api/lists')
      calls++
      const lists = calls === 1
        ? [{ id: 'list_2', name: 'Existing' }]
        : [
          { id: 'list_3', name: 'New tier' },
          { id: 'list_2', name: 'Existing' },
        ]
      return new Response(JSON.stringify({ lists }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'iterable-key' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.iterable!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    expect(baseline.nextCursor).toEqual({ seenIds: ['list_2'] })
    const result = await EVENT_TRIGGER_PROVIDERS.iterable!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.map(event => event.id)).toEqual(['list_3'])
  })

  it('Smartsheet: baseline snapshots existing rows and emits later rows', async () => {
    let calls = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.smartsheet.com/2.0/sheets/123/rows')
      calls++
      const data = calls === 1
        ? [{ id: 2, rowNumber: 2, cells: [{ columnId: 1, value: 'B' }] }]
        : [
          { id: 2, rowNumber: 2, cells: [{ columnId: 1, value: 'B' }] },
          { id: 3, rowNumber: 3, cells: [{ columnId: 1, value: 'C' }] },
        ]
      return new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'smartsheet-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.smartsheet!.poll(ctx, { sheetId: '123' }, null)
    expect(baseline.events).toEqual([])
    expect(baseline.nextCursor).toEqual({ lastId: '2' })
    const result = await EVENT_TRIGGER_PROVIDERS.smartsheet!.poll(ctx, { sheetId: '123' }, baseline.nextCursor)
    expect(result.events.map(event => event.id)).toEqual(['3'])
  })

  it('Smartsheet: snapshots the final page rather than the oldest page', async () => {
    const requestedPages: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      const page = url.searchParams.get('page') || '1'
      requestedPages.push(page)
      const data = page === '1'
        ? [{ id: 1, rowNumber: 1, cells: [] }]
        : [{ id: 250, rowNumber: 250, cells: [] }]
      return new Response(JSON.stringify({ data, totalPages: 3, pageNumber: Number(page), pageSize: 100, totalCount: 250 }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const baseline = await EVENT_TRIGGER_PROVIDERS.smartsheet!.poll(makeCtx({ accessToken: 'smartsheet-token' }), { sheetId: '123' }, null)
    expect(requestedPages).toEqual(['1', '3'])
    expect(baseline.events).toEqual([])
    expect(baseline.nextCursor).toEqual({ lastId: '250' })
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
    expect(result.events.map(event => event.id)).toEqual(['i-row-3'])
  })

  it('Supabase: rejects loopback project URLs before making an outbound request', async () => {
    globalThis.fetch = (async () => {
      throw new Error('fetch must not be reached for loopback URLs')
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'sb-service-key', site: 'https://127.0.0.1' })
    await expect(EVENT_TRIGGER_PROVIDERS.supabase!.poll(ctx, { table: 'users' }, { lastId: '' })).rejects.toThrow(/private\/internal IP/)
  })

  it('Aircall: baseline snapshots existing calls and emits later calls', async () => {
    let calls = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.aircall.io/v1/calls')
      calls++
      const data = calls === 1
        ? [{ id: 202, direction: 'inbound', status: 'done', duration: 120 }]
        : [
          { id: 203, direction: 'inbound', status: 'done', duration: 180, started_at: '2024-01-03T00:00:00Z' },
          { id: 202, direction: 'inbound', status: 'done', duration: 120 },
        ]
      return new Response(JSON.stringify({ calls: data }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ username: 'api-id', password: 'api-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.aircall!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    expect(baseline.nextCursor).toEqual({ lastId: '202' })
    const result = await EVENT_TRIGGER_PROVIDERS.aircall!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.map(event => event.id)).toEqual(['203'])
  })

  it('RingCentral: baseline snapshots existing call records and emits later calls', async () => {
    let calls = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('platform.ringcentral.com/restapi')
      calls++
      const records = calls === 1
        ? [{ id: 'call_2', direction: 'Inbound', duration: 120, result: 'Connected', startTime: '2024-01-02T00:00:00Z' }]
        : [
          { id: 'call_3', direction: 'Outbound', duration: 300, result: 'Connected', startTime: '2024-01-03T00:00:00Z' },
          { id: 'call_2', direction: 'Inbound', duration: 120, result: 'Connected', startTime: '2024-01-02T00:00:00Z' },
        ]
      return new Response(JSON.stringify({ records }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'rc-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.ringcentral!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    expect(baseline.nextCursor).toEqual({ lastId: 'call_2', lastStartTime: '2024-01-02T00:00:00Z' })
    const result = await EVENT_TRIGGER_PROVIDERS.ringcentral!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.map(event => event.id)).toEqual(['call_3'])
  })

  it('GetResponse: baseline snapshots existing contacts and emits later additions', async () => {
    let calls = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.getresponse.com/v3/contacts')
      calls++
      const rows = calls === 1
        ? [{ contactId: 'c_2', email: 'old@example.com', name: 'Old', createdOn: '2024-01-02T00:00:00+0000' }]
        : [
          { contactId: 'c_3', email: 'c@example.com', name: 'Carol', createdOn: '2024-01-03T00:00:00+0000' },
          { contactId: 'c_2', email: 'old@example.com', name: 'Old', createdOn: '2024-01-02T00:00:00+0000' },
        ]
      return new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'gr-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.getresponse!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    expect(baseline.nextCursor).toEqual({ lastId: 'c_2' })
    const result = await EVENT_TRIGGER_PROVIDERS.getresponse!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.map(event => event.id)).toEqual(['c_3'])
  })
})
