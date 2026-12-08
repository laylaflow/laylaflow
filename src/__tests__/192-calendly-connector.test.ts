/**
 * Calendly workflow connector — real-world coverage for the scheduling
 * templates (#4, #5, #73, etc.) in the 150-template library.
 *
 * Confirms:
 *   - Registered in the runtime connector registry.
 *   - Listed in the connector-sdk manifest with the api_key auth type.
 *   - Listed in the automation-hub-page legacy catalog under Productivity.
 *   - Each operation hits the right Calendly API v2 endpoint with the
 *     Authorization: Bearer <personal access token> header.
 *   - Missing credentials produce the right error without hitting the
 *     network.
 *   - list_event_types and list_events clamp the per_page to Calendly's
 *     documented max of 100.
 *   - Write operations (cancel_event, create_one_off_invite) send the
 *     right HTTP method and body shape, with the right URL.
 *   - cancel_event posts to <event-uri>/cancellation.
 *   - testConnection returns true on 200 and false on 401 / missing
 *     credentials.
 *
 * No real API call is made: globalThis.fetch is stubbed per-test.
 */
import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import calendlyConnector from '@/services/connectors/calendly'
import { listConnectors, listOperations } from '@/services/connectors/registry'
import { loadIntegrationManifest } from '@/services/connector-sdk'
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

describe('calendly connector registration', () => {
  it('is registered under the key calendly', () => {
    const c = listConnectors().find(c => c.key === 'calendly')
    expect(c).toBeDefined()
    expect(c?.name).toBe('Calendly')
  })

  it('exposes the 6 operations the templates need', () => {
    expect(listOperations('calendly').sort()).toEqual(['cancel_event', 'create_one_off_invite', 'get_event', 'get_user', 'list_event_types', 'list_events'].sort())
  })

  it('connector-sdk manifest lists calendly with api_key auth', () => {
    const m = loadIntegrationManifest('calendly')
    expect(m).toBeDefined()
    expect(m?.authTypes).toEqual(['api_key'])
    expect(m?.operations.length).toBe(6)
  })

  it('automation hub legacy catalog includes calendly under Productivity', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')).toMatch(/key:'calendly',\s*name:'Calendly',\s*category:'Productivity'/)
  })
})

describe('calendly connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('get_user sends a GET to /users/me with the Bearer token header', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { resource: { uri: 'https://api.calendly.com/users/ABC', email: 'ana@x.com' } } } })
    const r = await calendlyConnector.operations.get_user.execute(ctx({ apiKey: 'CAL-XXX' }), {})
    expect(r.error).toBeUndefined()
    expect(r.data).toEqual({ uri: 'https://api.calendly.com/users/ABC', email: 'ana@x.com' })
    expect(captured[0]?.method).toBe('GET')
    expect(captured[0]?.url).toBe('https://api.calendly.com/users/me')
    expect(captured[0]?.headers['Authorization']).toBe('Bearer CAL-XXX')
  })

  it('list_event_types clamps per_page to 100', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { collection: [{ name: '30 min call', uri: 'https://api.calendly.com/event_types/1' }] } } })
    const r = await calendlyConnector.operations.list_event_types.execute(ctx({ apiKey: 'CAL-XXX' }), { page_size: 9999, user: 'https://api.calendly.com/users/ABC' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toContain('per_page=100')
    expect(captured[0]?.url).toContain('user=')
    expect((r.data as Record<string, unknown>).event_types).toEqual([{ name: '30 min call', uri: 'https://api.calendly.com/event_types/1' }])
  })

  it('list_events forwards status, min_start_time, max_start_time and per_page', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { collection: [] } } })
    await calendlyConnector.operations.list_events.execute(ctx({ apiKey: 'CAL-XXX' }), {
      user: 'https://api.calendly.com/users/ABC',
      status: 'active',
      min_start_time: '2026-11-19T00:00:00Z',
      max_start_time: '2026-11-30T00:00:00Z',
      page_size: 50,
    })
    expect(captured[0]?.url).toContain('status=active')
    expect(captured[0]?.url).toContain('min_start_time=2026-11-19T00%3A00%3A00Z')
    expect(captured[0]?.url).toContain('max_start_time=2026-11-30T00%3A00%3A00Z')
    expect(captured[0]?.url).toContain('per_page=50')
  })

  it('get_event sends a GET to the full event URI', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { resource: { uri: 'https://api.calendly.com/scheduled_events/1', status: 'active' } } } })
    const r = await calendlyConnector.operations.get_event.execute(ctx({ apiKey: 'CAL-XXX' }), { uri: 'https://api.calendly.com/scheduled_events/1' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toBe('https://api.calendly.com/scheduled_events/1')
  })

  it('cancel_event sends a POST to <uri>/cancellation with the reason in the body', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { resource: { status: 'canceled' } } } })
    const r = await calendlyConnector.operations.cancel_event.execute(ctx({ apiKey: 'CAL-XXX' }), {
      uri: 'https://api.calendly.com/scheduled_events/1',
      reason: 'Schedule conflict',
    })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.method).toBe('POST')
    expect(captured[0]?.url).toBe('https://api.calendly.com/scheduled_events/1/cancellation')
    expect(captured[0]?.body).toContain('"reason":"Schedule conflict"')
  })

  it('create_one_off_invite sends a POST to /one_off_event_invites with start_time, end_time, event_type', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 201, json: { resource: { uri: 'https://api.calendly.com/one_off_event_invites/1' } } } })
    const r = await calendlyConnector.operations.create_one_off_invite.execute(ctx({ apiKey: 'CAL-XXX' }), {
      start_time: '2026-11-20T10:00:00Z',
      end_time: '2026-11-20T10:30:00Z',
      event_type: 'https://api.calendly.com/event_types/1',
      invitees: ['guest@x.com'],
    })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.method).toBe('POST')
    expect(captured[0]?.url).toBe('https://api.calendly.com/one_off_event_invites')
    expect(captured[0]?.body).toContain('"start_time":"2026-11-20T10:00:00Z"')
    expect(captured[0]?.body).toContain('"end_time":"2026-11-20T10:30:00Z"')
    expect(captured[0]?.body).toContain('"event_type":"https://api.calendly.com/event_types/1"')
    expect(captured[0]?.body).toContain('"invitees":["guest@x.com"]')
  })

  it('rejects when the access token is missing', async () => {
    const r = await calendlyConnector.operations.get_user.execute(ctx(), {})
    expect(r.error).toBe('Calendly personal access token is required')
  })

  it('rejects when an event uri is missing for get_event or cancel_event', async () => {
    const r1 = await calendlyConnector.operations.get_event.execute(ctx({ apiKey: 'CAL-XXX' }), {})
    expect(r1.error).toBe('uri (the full event URI) is required')
    const r2 = await calendlyConnector.operations.cancel_event.execute(ctx({ apiKey: 'CAL-XXX' }), {})
    expect(r2.error).toBe('uri (the full event URI) is required')
  })

  it('create_one_off_invite requires start_time, end_time, and event_type', async () => {
    const r1 = await calendlyConnector.operations.create_one_off_invite.execute(ctx({ apiKey: 'CAL-XXX' }), { start_time: '2026-11-20T10:00:00Z' })
    expect(r1.error).toBe('start_time, end_time, and event_type (the event type URI) are required')
    const r2 = await calendlyConnector.operations.create_one_off_invite.execute(ctx({ apiKey: 'CAL-XXX' }), { start_time: '2026-11-20T10:00:00Z', end_time: '2026-11-20T10:30:00Z' })
    expect(r2.error).toBe('start_time, end_time, and event_type (the event type URI) are required')
  })

  it('surfaces a Calendly API error with the upstream message', async () => {
    stubFetch(() => ({ status: 401, json: { message: 'Unauthorized' } }))
    const r = await calendlyConnector.operations.get_user.execute(ctx({ apiKey: 'CAL-bad' }), {})
    expect(r.error).toBe('Unauthorized')
  })

  it('falls back to the title field when message is absent (Calendly uses both shapes)', async () => {
    stubFetch(() => ({ status: 404, json: { title: 'Event not found' } }))
    const r = await calendlyConnector.operations.get_event.execute(ctx({ apiKey: 'CAL-XXX' }), { uri: 'https://api.calendly.com/scheduled_events/missing' })
    expect(r.error).toBe('Event not found')
  })

  it('testConnection returns true on 200 and false on 401', async () => {
    stubFetch(() => ({ status: 200, json: { resource: {} } }))
    expect(await calendlyConnector.testConnection!(ctx({ apiKey: 'CAL-XXX' }))).toBe(true)
    stubFetch(() => ({ status: 401, json: { message: 'Bad token' } }))
    expect(await calendlyConnector.testConnection!(ctx({ apiKey: 'CAL-bad' }))).toBe(false)
  })

  it('testConnection returns false without making the request when the token is missing', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const ok = await calendlyConnector.testConnection!(ctx({}))
    expect(ok).toBe(false)
    expect(called).toBe(false)
  })
})
