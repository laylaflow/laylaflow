/**
 * Eventbrite and Luma — events connectors for #30 (ticket buyer to VIP
 * nurture flow). Eventbrite uses Bearer auth; Luma uses x-luma-api-key.
 */
import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import eventbriteConnector from '@/services/connectors/eventbrite'
import lumaConnector from '@/services/connectors/luma'
import { listConnectors, listOperations } from '@/services/connectors/registry'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch
type Call = { url: string; method: string; headers: Record<string, string>; body: string | undefined }

function stubFetch(handler: (call: Call) => { status?: number; json: unknown }) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {}
    if (init?.headers) { const h = init.headers as Record<string, string>; for (const [k, v] of Object.entries(h)) headers[k] = String(v) }
    const call: Call = { url: String(input), method: String(init?.method ?? 'GET'), headers, body: init?.body ? String(init.body) : undefined }
    const result = handler(call)
    return new Response(JSON.stringify(result.json), { status: result.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
}
afterEach(() => { globalThis.fetch = originalFetch })
function ctx(auth: Record<string, unknown> = {}): ConnectorContext { return { auth: { type: 'api_key', ...auth } } as ConnectorContext }

// ─── Eventbrite ──────────────────────────────────────────────────────────

describe('eventbrite connector', () => {
  it('is registered under the key eventbrite', () => { expect(listConnectors().find(c => c.key === 'eventbrite')).toBeDefined() })
  it('exposes 5 operations', () => { expect(listOperations('eventbrite').sort()).toEqual(['create_event', 'get_attendee', 'get_event', 'list_attendees', 'list_events'].sort()) })
  it('manifest lists eventbrite with api_key auth', () => { const m = loadIntegrationManifest('eventbrite'); expect(m?.authTypes).toEqual(['api_key']); expect(m?.operations.length).toBe(5) })
  it('automation hub includes eventbrite under Events', async () => { const { readFileSync } = await import('node:fs'); expect(readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')).toMatch(/key:'eventbrite',\s*name:'Eventbrite',\s*category:'Events'/) })

  beforeEach(() => { globalThis.fetch = originalFetch })

  it('get_event sends a GET to /v3/events/<id>/ with the Bearer token', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { id: 'e1', name: { text: 'Workshop' } } } })
    const r = await eventbriteConnector.operations.get_event.execute(ctx({ apiKey: 'EB-XXX' }), { event_id: 'e1' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toBe('https://www.eventbriteapi.com/v3/events/e1/')
    expect(captured[0]?.headers['Authorization']).toBe('Bearer EB-XXX')
  })

  it('list_events clamps page_size to 100 and forwards status', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { events: [{ id: 'e1' }], pagination: {} } } })
    await eventbriteConnector.operations.list_events.execute(ctx({ apiKey: 'EB-XXX' }), { page_size: 9999, status: 'live' })
    expect(captured[0]?.url).toContain('page_size=100')
    expect(captured[0]?.url).toContain('status=live')
  })

  it('list_attendees sends a GET to /v3/events/<id>/attendees/', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { attendees: [{ id: 'a1' }], pagination: {} } } })
    await eventbriteConnector.operations.list_attendees.execute(ctx({ apiKey: 'EB-XXX' }), { event_id: 'e1', page_size: 50 })
    expect(captured[0]?.url).toContain('/v3/events/e1/attendees/')
    expect(captured[0]?.url).toContain('page_size=50')
  })

  it('create_event sends a POST with the event wrapped in {event:{...}}', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { id: 'e1', name: { text: 'New' } } } })
    const r = await eventbriteConnector.operations.create_event.execute(ctx({ apiKey: 'EB-XXX' }), {
      name: { html: 'New Workshop' }, start: { utc: '2026-12-01T10:00:00Z', timezone: 'Africa/Lagos' }, end: { utc: '2026-12-01T12:00:00Z', timezone: 'Africa/Lagos' }, currency: 'NGN',
    })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.method).toBe('POST')
    const body = JSON.parse(captured[0]?.body || '{}')
    expect(body.event.name.html).toBe('New Workshop')
    expect(body.event.currency).toBe('NGN')
  })

  it('create_event requires name, start, end', async () => {
    const r1 = await eventbriteConnector.operations.create_event.execute(ctx({ apiKey: 'EB-XXX' }), { start: {}, end: {} })
    expect(r1.error).toBe('name (the event name object) is required')
  })

  it('rejects when the token is missing', async () => {
    const r = await eventbriteConnector.operations.get_event.execute(ctx(), { event_id: 'e1' })
    expect(r.error).toBe('Eventbrite private token is required')
  })

  it('testConnection returns true on 200', async () => {
    stubFetch(() => ({ status: 200, json: { id: 'me' } }))
    expect(await eventbriteConnector.testConnection!(ctx({ apiKey: 'EB-XXX' }))).toBe(true)
  })
})

// ─── Luma ─────────────────────────────────────────────────────────────────

describe('luma connector', () => {
  it('is registered under the key luma', () => { expect(listConnectors().find(c => c.key === 'luma')).toBeDefined() })
  it('exposes 4 operations', () => { expect(listOperations('luma').sort()).toEqual(['get_event', 'get_guest', 'list_events', 'list_guests'].sort()) })
  it('manifest lists luma with api_key auth', () => { const m = loadIntegrationManifest('luma'); expect(m?.authTypes).toEqual(['api_key']); expect(m?.operations.length).toBe(4) })
  it('automation hub includes luma under Events', async () => { const { readFileSync } = await import('node:fs'); expect(readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')).toMatch(/key:'luma',\s*name:'Luma',\s*category:'Events'/) })

  beforeEach(() => { globalThis.fetch = originalFetch })

  it('get_event sends a GET to /public/v1/event/get?api_id=<id> with the x-luma-api-key header', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { api_id: 'evt-1', name: 'Workshop' } } })
    const r = await lumaConnector.operations.get_event.execute(ctx({ apiKey: 'LUMA-KEY' }), { event_id: 'evt-1' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toBe('https://api.lu.ma/public/v1/event/get?api_id=evt-1')
    expect(captured[0]?.headers['x-luma-api-key']).toBe('LUMA-KEY')
  })

  it('list_events clamps limit to 100', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { events: [], has_more: false } } })
    await lumaConnector.operations.list_events.execute(ctx({ apiKey: 'LUMA-KEY' }), { limit: 9999 })
    expect(captured[0]?.url).toContain('limit=100')
  })

  it('list_guests forwards event_id and clamps limit', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { guests: [{ api_id: 'g1' }], has_more: false } } })
    const r = await lumaConnector.operations.list_guests.execute(ctx({ apiKey: 'LUMA-KEY' }), { event_id: 'evt-1', limit: 9999, status: 'approved' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toContain('event_api_id=evt-1')
    expect(captured[0]?.url).toContain('limit=100')
    expect(captured[0]?.url).toContain('status=approved')
  })

  it('rejects when the key is missing', async () => {
    const r = await lumaConnector.operations.get_event.execute(ctx(), { event_id: 'x' })
    expect(r.error).toBe('Luma API key is required')
  })

  it('testConnection returns true on 200', async () => {
    stubFetch(() => ({ status: 200, json: { events: [], has_more: false } }))
    expect(await lumaConnector.testConnection!(ctx({ apiKey: 'LUMA-KEY' }))).toBe(true)
  })
})
