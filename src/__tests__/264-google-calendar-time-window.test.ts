import { afterEach, describe, expect, it } from 'bun:test'
import googleCalendarConnector from '@/services/connectors/google-calendar'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
const ctx = { auth: { type: 'oauth2' as const, accessToken: 'google-test' }, env: {} }

function stubCalendar(payload: unknown = { id: 'event-1', status: 'confirmed' }) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return calls
}

describe('Google Calendar event time validation', () => {
  it('rejects impossible calendar dates and reversed event windows before calling Google', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as unknown as typeof fetch
    const impossible = await googleCalendarConnector.operations.create_event.execute(ctx, {
      summary: 'Test', start: '2026-02-30T09:00:00Z', end: '2026-03-01T10:00:00Z',
    })
    const reversed = await googleCalendarConnector.operations.create_event.execute(ctx, {
      summary: 'Test', start: '2026-11-24T11:00:00Z', end: '2026-11-24T10:00:00Z',
    })
    expect(impossible.error).toBe('start and end must be valid ISO 8601 date-times with an offset')
    expect(reversed.error).toBe('end must be after start')
    expect(called).toBe(false)
  })

  it('sends a valid event window unchanged', async () => {
    const calls = stubCalendar()
    const result = await googleCalendarConnector.operations.create_event.execute(ctx, {
      summary: 'Planning', start: '2026-11-24T09:00:00+01:00', end: '2026-11-24T10:00:00+01:00',
    })
    expect(result.error).toBeUndefined()
    expect(JSON.parse(String(calls[0].init?.body))).toMatchObject({
      summary: 'Planning', start: { dateTime: '2026-11-24T09:00:00+01:00' }, end: { dateTime: '2026-11-24T10:00:00+01:00' },
    })
  })

  it('rejects reversed list-events windows before calling Google', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as unknown as typeof fetch
    const result = await googleCalendarConnector.operations.list_events.execute(ctx, {
      time_min: '2026-11-24T12:00:00Z', time_max: '2026-11-24T11:00:00Z',
    })
    expect(result.error).toBe('time_max must be after time_min')
    expect(called).toBe(false)
  })
})
