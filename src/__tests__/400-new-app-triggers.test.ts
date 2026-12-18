import { afterEach, describe, expect, it } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { INTEGRATION_EVENTS, isEventTriggerEvent, isEventTriggerIntegration } from '@/services/event-triggers/types'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import { parseTypeformResponses } from '@/services/event-triggers/providers/typeform'
import { parseAirtableRecords } from '@/services/event-triggers/providers/airtable'
import { buildDriveQuery } from '@/services/event-triggers/providers/google-drive'
import { parseShopifyOrders } from '@/services/event-triggers/providers/shopify'
import type { ConnectorContext } from '@/services/connectors/types'

const NEW = [
  ['shopify', 'new_order'], ['typeform', 'new_response'], ['airtable', 'new_record'],
  ['google_drive', 'new_file'], ['activecampaign', 'new_contact'],
] as const

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('new app triggers: registration', () => {
  for (const [id, event] of NEW) {
    it(`${id} is registered with event ${event} and a picker option`, () => {
      expect(isEventTriggerIntegration(id)).toBe(true)
      expect(isEventTriggerEvent(event)).toBe(true)
      expect(INTEGRATION_EVENTS[id]).toBe(event)
      expect(EVENT_TRIGGER_PROVIDERS[id]).toBeDefined()
      expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some(option => option.id === id && option.event === event)).toBe(true)
    })
  }
  it('config checks for the ones that need a target', () => {
    expect(validateEventTriggerConfig('typeform', {})).not.toEqual([])
    expect(validateEventTriggerConfig('typeform', { formId: 'abC123' })).toEqual([])
    expect(validateEventTriggerConfig('airtable', { baseId: 'bad', table: 'T' })).not.toEqual([])
    expect(validateEventTriggerConfig('airtable', { baseId: 'appAbcdefgh12345', table: 'Leads' })).toEqual([])
    expect(validateEventTriggerConfig('google_drive', { folderId: "x' or true" })).not.toEqual([])
    expect(validateEventTriggerConfig('google_drive', {})).toEqual([])
  })
})

describe('Shopify new order', () => {
  it('delivers orders above the cursor, oldest first, with the cursor after each', () => {
    const events = parseShopifyOrders({ orders: [{ id: 30, name: '#3' }, { id: 10, name: '#1' }, { id: 20, name: '#2', line_items: [{ title: 'Hat', quantity: 2, price: '5.00' }] }] }, { lastId: '10' })
    expect(events.map(event => event.id)).toEqual(['20', '30'])
    expect(events[0].payload).toMatchObject({ name: '#2', items: [{ title: 'Hat', quantity: 2 }] })
    expect(events[1].cursor).toEqual({ lastId: '30' })
  })
  const ctx: ConnectorContext = { auth: { type: 'api_key', apiKey: 'shpat_secret', shop: 'acme.myshopify.com' } as ConnectorContext['auth'], env: {} }
  const original = globalThis.fetch
  afterEach(() => { globalThis.fetch = original })
  it('baselines on the newest order id, then fetches only newer ones, and never leaks the token', async () => {
    const urls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input))
      return json({ orders: [{ id: 99, name: '#99' }] })
    }) as unknown as typeof fetch
    const provider = EVENT_TRIGGER_PROVIDERS.shopify!
    const baseline = await provider.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    expect(baseline.nextCursor).toEqual({ lastId: '99' })
    urls.length = 0
    const next = await provider.poll(ctx, {}, { lastId: '50' })
    expect(urls[0]).toContain('https://acme.myshopify.com/admin/api/')
    expect(urls[0]).toContain('since_id=50')
    expect(next.events.map(event => event.id)).toEqual(['99'])
    expect(JSON.stringify(next)).not.toContain('shpat_secret')
  })
  it('refuses a shop domain that is not a myshopify.com host', async () => {
    const bad: ConnectorContext = { auth: { type: 'api_key', apiKey: 'k', shop: 'evil.example.com' } as ConnectorContext['auth'], env: {} }
    await expect(EVENT_TRIGGER_PROVIDERS.shopify!.poll(bad, {}, { lastId: '1' })).rejects.toMatchObject({ kind: 'permanent' })
  })
})

describe('Typeform new response', () => {
  const item = (token: string, submitted_at: string) => ({ token, submitted_at, landed_at: submitted_at, answers: [{ field: { id: 'f1' }, type: 'text', text: `hi ${token}` }, { field: { id: 'f2' }, type: 'choice', choice: { label: 'Yes' } }], hidden: { utm: 'x' } })
  it('delivers each response once, including two that share a timestamp', () => {
    const cursor = { since: '2026-01-01T00:00:10Z', seen: ['b'] }
    const events = parseTypeformResponses({ items: [item('c', '2026-01-01T00:00:20Z'), item('b', '2026-01-01T00:00:10Z'), item('d', '2026-01-01T00:00:10Z'), item('a', '2026-01-01T00:00:05Z')] }, cursor)
    expect(events.map(event => event.id)).toEqual(['d', 'c'])
    expect(events[0].payload).toMatchObject({ responseId: 'd', answers: [{ fieldId: 'f1', value: 'hi d' }, { fieldId: 'f2', value: 'Yes' }], hidden: { utm: 'x' } })
    expect(parseTypeformResponses({ items: [item('c', '2026-01-01T00:00:20Z'), item('d', '2026-01-01T00:00:10Z')] }, events[1].cursor as { since: string; seen: string[] })).toEqual([])
  })
  const original = globalThis.fetch
  afterEach(() => { globalThis.fetch = original })
  it('baselines without a request, then asks only for responses since the cursor', async () => {
    const urls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => { urls.push(String(input)); return json({ items: [item('z', '2999-01-01T00:00:00Z')] }) }) as unknown as typeof fetch
    const ctx: ConnectorContext = { auth: { apiKey: 'tfp_secret' } as ConnectorContext['auth'], env: {} }
    const provider = EVENT_TRIGGER_PROVIDERS.typeform!
    const baseline = await provider.poll(ctx, { formId: 'abC123' }, null)
    expect(baseline.events).toEqual([])
    expect(urls).toHaveLength(0)
    const result = await provider.poll(ctx, { formId: 'abC123' }, baseline.nextCursor)
    expect(urls[0]).toContain('https://api.typeform.com/forms/abC123/responses?')
    expect(urls[0]).toContain('sort=submitted_at%2Casc')
    expect(result.events.map(event => event.id)).toEqual(['z'])
    expect(JSON.stringify(result)).not.toContain('tfp_secret')
  })
})

describe('Airtable new record', () => {
  it('delivers only records created after the cursor, oldest first', () => {
    const records = [
      { id: 'recC', createdTime: '2026-01-03T00:00:00.000Z', fields: { Name: 'c' } },
      { id: 'recA', createdTime: '2026-01-01T00:00:00.000Z', fields: {} },
      { id: 'recB', createdTime: '2026-01-02T00:00:00.000Z', fields: { Name: 'b' } },
    ]
    const events = parseAirtableRecords(records, { createdAfter: '2026-01-01T00:00:00.000Z' })
    expect(events.map(event => event.id)).toEqual(['recB', 'recC'])
    expect(events[0].payload).toMatchObject({ id: 'recB', fields: { Name: 'b' } })
  })
  const original = globalThis.fetch
  afterEach(() => { globalThis.fetch = original })
  it('filters by creation time in the request and reads further pages', async () => {
    const urls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input))
      return urls.length === 1
        ? json({ records: [{ id: 'recB', createdTime: '2999-01-02T00:00:00.000Z', fields: {} }], offset: 'itrNEXT' })
        : json({ records: [{ id: 'recA', createdTime: '2999-01-01T00:00:00.000Z', fields: {} }] })
    }) as unknown as typeof fetch
    const ctx: ConnectorContext = { auth: { apiKey: 'pat_secret' } as ConnectorContext['auth'], env: {} }
    const provider = EVENT_TRIGGER_PROVIDERS.airtable!
    const config = { baseId: 'appAbcdefgh12345', table: 'Leads' }
    const baseline = await provider.poll(ctx, config, null)
    expect(urls).toHaveLength(0)
    const result = await provider.poll(ctx, config, baseline.nextCursor)
    expect(urls).toHaveLength(2)
    expect(decodeURIComponent(urls[0].replace(/\+/g, ' '))).toContain("IS_AFTER(CREATED_TIME(), '")
    expect(urls[1]).toContain('offset=itrNEXT')
    expect(result.events.map(event => event.id)).toEqual(['recA', 'recB'])
    expect(JSON.stringify(result)).not.toContain('pat_secret')
  })
})

describe('Google Drive new file', () => {
  it('builds a query that skips folders and trash, and optionally stays in one folder', () => {
    expect(buildDriveQuery('2026-01-01T00:00:00.000Z', '')).toBe("createdTime > '2026-01-01T00:00:00.000Z' and trashed = false and mimeType != 'application/vnd.google-apps.folder'")
    expect(buildDriveQuery('2026-01-01T00:00:00.000Z', 'abc12345')).toContain("'abc12345' in parents")
  })
  const original = globalThis.fetch
  afterEach(() => { globalThis.fetch = original })
  it('baselines without a request and then delivers new files without the token', async () => {
    const urls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => { urls.push(String(input)); return json({ files: [{ id: 'f1', name: 'Invoice.pdf', mimeType: 'application/pdf', size: '1200', createdTime: '2999-01-01T00:00:00.000Z' }] }) }) as unknown as typeof fetch
    const ctx: ConnectorContext = { auth: { accessToken: 'ya29.secret' } as ConnectorContext['auth'], env: {} }
    const provider = EVENT_TRIGGER_PROVIDERS.google_drive!
    const baseline = await provider.poll(ctx, { folderId: '' }, null)
    expect(urls).toHaveLength(0)
    const result = await provider.poll(ctx, { folderId: '' }, baseline.nextCursor)
    expect(result.events[0].payload).toMatchObject({ id: 'f1', name: 'Invoice.pdf', size: 1200 })
    expect(JSON.stringify(result)).not.toContain('ya29.secret')
  })
})

describe('ActiveCampaign new contact', () => {
  const original = globalThis.fetch
  afterEach(() => { globalThis.fetch = original })
  it('baselines on the newest contact, then delivers only higher ids, oldest first', async () => {
    let call = 0
    globalThis.fetch = (async () => {
      call += 1
      return json({ contacts: call === 1 ? [{ id: '40', email: 'old@x.test' }] : [{ id: '43', email: 'c@x.test', firstName: 'C' }, { id: '41', email: 'a@x.test' }, { id: '40', email: 'old@x.test' }] })
    }) as unknown as typeof fetch
    const ctx: ConnectorContext = { auth: { type: 'api_key', apiKey: 'ac_secret', account: 'acme' } as ConnectorContext['auth'], env: {} }
    const provider = EVENT_TRIGGER_PROVIDERS.activecampaign!
    const baseline = await provider.poll(ctx, {}, null)
    expect(baseline.nextCursor).toEqual({ lastId: 40 })
    const result = await provider.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.map(event => event.id)).toEqual(['41', '43'])
    expect(JSON.stringify(result)).not.toContain('ac_secret')
  })
})
