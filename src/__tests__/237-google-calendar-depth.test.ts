import { afterEach, describe, expect, it } from 'bun:test'
import googleCalendar from '@/services/connectors/google-calendar'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { parseCalendarEvents } from '@/services/event-triggers/providers/google-calendar'
import type { ConnectorContext } from '@/services/connectors/types'

const ctx = (auth: Record<string, unknown> = { accessToken: 'ya29.test' }): ConnectorContext =>
  ({ auth: { type: 'oauth2', ...auth } as ConnectorContext['auth'], env: {} })
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

function fake(handler: (url: URL, init: RequestInit) => { status?: number; body?: unknown; headers?: Record<string, string> }) {
  const calls: Array<{ url: URL; init: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push({ url, init: init ?? {} })
    const r = handler(url, init ?? {})
    const status = r.status ?? 200
    return new Response(status === 204 ? null : JSON.stringify(r.body ?? {}), { status, headers: { 'content-type': 'application/json', ...(r.headers ?? {}) } })
  }) as unknown as typeof fetch
  return calls
}
const ops = googleCalendar.operations
const run = (name: string, input: Record<string, unknown>, c = ctx()) => ops[name].execute(c, input)
const ev = (over: Record<string, unknown> = {}) => ({
  id: 'abc123', status: 'confirmed', summary: 'Standup', description: 'Daily', location: 'Room 1', htmlLink: 'https://calendar.google.com/e/abc123',
  start: { dateTime: '2026-11-23T09:00:00+01:00' }, end: { dateTime: '2026-11-23T09:15:00+01:00' }, organizer: { email: 'boss@example.com' },
  attendees: [{ email: 'a@example.com', responseStatus: 'accepted' }], created: '2026-11-01T10:00:00.000Z', updated: '2026-11-20T10:00:00.000Z', creator: { email: 'leak@example.com' }, ...over,
})

describe('Google Calendar operations', () => {
  it('registers all six operations', () => {
    expect(Object.keys(ops).sort()).toEqual(['create_event', 'delete_event', 'free_busy', 'get_event', 'list_events', 'update_event'])
  })
  it('requires a token and validates before any request', async () => {
    const calls = fake(() => ({ body: {} }))
    expect((await run('list_events', {}, ctx({}))).error).toContain('access token')
    expect((await run('get_event', { event_id: '../x' })).error).toContain('event_id')
    expect((await run('list_events', { calendar_id: 'bad id!' })).error).toContain('calendar_id')
    expect((await run('list_events', { time_min: 'tomorrow' })).error).toContain('time_min')
    expect((await run('update_event', { event_id: 'abc' })).error).toContain('at least one field')
    expect((await run('update_event', { event_id: 'abc', attendees: ['nope'] })).error).toContain('valid email')
    expect((await run('free_busy', { time_min: '2026-11-23T10:00:00Z', time_max: '2026-11-23T09:00:00Z' })).error).toContain('after')
    expect(calls).toHaveLength(0)
  })
  it('list_events sends a bounded, ordered query and maps whitelisted fields', async () => {
    const calls = fake(() => ({ body: { items: [ev()], nextPageToken: 'next' } }))
    const r = await run('list_events', { time_min: '2026-11-23T00:00:00Z', query: 'standup', max_results: 9999 })
    const q = calls[0].url.searchParams
    expect(calls[0].url.pathname).toBe('/calendar/v3/calendars/primary/events')
    expect(q.get('maxResults')).toBe('250')
    expect(q.get('singleEvents')).toBe('true')
    expect(q.get('orderBy')).toBe('startTime')
    expect(q.get('timeMin')).toBe('2026-11-23T00:00:00Z')
    expect(q.get('q')).toBe('standup')
    const data = r.data as { events: Array<Record<string, unknown>>; hasMore: boolean; nextPageToken: string }
    expect(data.hasMore).toBe(true)
    expect(data.events[0]).toMatchObject({ id: 'abc123', summary: 'Standup', start: '2026-11-23T09:00:00+01:00', organizer: 'boss@example.com', attendeeCount: 1 })
    expect(JSON.stringify(r.data)).not.toContain('leak@example.com')
  })
  it('get_event reads one event; a Google error body becomes a readable message with retry fields', async () => {
    fake(() => ({ body: ev() }))
    expect(((await run('get_event', { event_id: 'abc123' })).data as Record<string, unknown>).summary).toBe('Standup')
    fake(() => ({ status: 404, body: { error: { message: 'Not Found' } } }))
    expect((await run('get_event', { event_id: 'abc123' })).error).toBe('Google Calendar: Not Found')
    fake(() => ({ status: 429, body: { error: { message: 'Rate Limit Exceeded' } }, headers: { 'retry-after': '3' } }))
    const limited = await run('get_event', { event_id: 'abc123' })
    expect(limited).toMatchObject({ status: 429, retryAfterMs: 3000 })
  })
  it('update_event sends only the given fields as a PATCH and reports what changed', async () => {
    const calls = fake(() => ({ body: ev({ summary: 'New title' }) }))
    const r = await run('update_event', { event_id: 'abc123', summary: '  New title ', start: '2026-11-23T10:00:00Z', send_updates: 'none' })
    expect(calls[0].init.method).toBe('PATCH')
    expect(calls[0].url.searchParams.get('sendUpdates')).toBe('none')
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ summary: 'New title', start: { dateTime: '2026-11-23T10:00:00Z' } })
    expect((r.data as { updatedFields: string[] }).updatedFields).toEqual(['summary', 'start'])
  })
  it('delete_event succeeds, and treats an already-deleted event (410) as success so retries are safe', async () => {
    const calls = fake(() => ({ status: 204 }))
    expect((await run('delete_event', { event_id: 'abc123' })).data).toEqual({ eventId: 'abc123', deleted: true, alreadyDeleted: false })
    expect(calls[0].init.method).toBe('DELETE')
    fake(() => ({ status: 410, body: { error: { message: 'Resource has been deleted' } } }))
    expect((await run('delete_event', { event_id: 'abc123' })).data).toEqual({ eventId: 'abc123', deleted: true, alreadyDeleted: true })
    fake(() => ({ status: 403, body: { error: { message: 'Forbidden' } } }))
    expect((await run('delete_event', { event_id: 'abc123' })).error).toBe('Google Calendar: Forbidden')
  })
  it('free_busy posts the window and summarizes busy ranges per calendar', async () => {
    const calls = fake(() => ({ body: { calendars: { primary: { busy: [{ start: '2026-11-23T09:00:00Z', end: '2026-11-23T10:00:00Z' }] }, 'x@group.calendar.google.com': { busy: [], errors: [{ reason: 'notFound' }] } } } }))
    const r = await run('free_busy', { time_min: '2026-11-23T08:00:00Z', time_max: '2026-11-23T12:00:00Z', calendar_ids: ['primary', 'x@group.calendar.google.com'] })
    expect(calls[0].url.pathname).toBe('/calendar/v3/freeBusy')
    expect(JSON.parse(String(calls[0].init.body)).items).toEqual([{ id: 'primary' }, { id: 'x@group.calendar.google.com' }])
    const data = r.data as { calendars: Array<{ calendarId: string; busy: unknown[]; error: string | null }>; isFree: boolean }
    expect(data.isFree).toBe(false)
    expect(data.calendars[1].error).toBe('notFound')
  })
})

describe('Google Calendar new-or-updated-event trigger', () => {
  const provider = EVENT_TRIGGER_PROVIDERS.google_calendar!
  const cursor = { updatedMin: '2026-11-20T00:00:00.000Z', ids: [] as string[] }
  it('is registered and validates its config', () => {
    expect(provider).toBeDefined()
    expect(INTEGRATION_EVENTS.google_calendar).toBe('new_event')
    expect(validateEventTriggerConfig('google_calendar', { calendarId: 'primary' })).toEqual([])
    expect(validateEventTriggerConfig('google_calendar', { calendarId: 'bad id!' }).length).toBe(1)
    expect(validateEventTriggerConfig('google_calendar', { includeCancelled: 'yes' }).length).toBe(1)
  })
  it('baseline fetches nothing', async () => {
    const calls = fake(() => ({ body: { items: [] } }))
    const r = await provider.poll(ctx(), {}, null)
    expect(calls).toHaveLength(0)
    expect(r.events).toEqual([])
    expect(Date.parse((r.nextCursor as { updatedMin: string }).updatedMin)).toBeGreaterThan(Date.now() - 5000)
  })
  it('asks for changes since the cursor, oldest change first, and delivers new and changed events', async () => {
    const calls = fake(() => ({ body: { items: [
      ev({ id: 'e1', updated: '2026-11-21T08:00:00.000Z', created: '2026-11-21T07:59:00.000Z' }),
      ev({ id: 'e2', updated: '2026-11-21T09:00:00.000Z', created: '2026-11-01T00:00:00.000Z' }),
    ] } }))
    const r = await provider.poll(ctx(), { calendarId: 'team@group.calendar.google.com' }, cursor)
    const q = calls[0].url.searchParams
    expect(decodeURIComponent(calls[0].url.pathname)).toContain('team@group.calendar.google.com')
    expect(q.get('updatedMin')).toBe(cursor.updatedMin)
    expect(q.get('orderBy')).toBe('updated')
    expect(q.get('showDeleted')).toBe('true')
    expect(r.events.map(e => (e.payload as { id: string }).id)).toEqual(['e1', 'e2'])
    expect(r.events.map(e => (e.payload as { isNew: boolean }).isNew)).toEqual([true, false])
    expect(r.events[0].id).toBe('e1@2026-11-21T08:00:00.000Z')
    expect(r.nextCursor).toEqual({ updatedMin: '2026-11-21T09:00:00.000Z', ids: ['e2'] })
    expect(JSON.stringify(r)).not.toContain('ya29.test')
    expect(JSON.stringify(r)).not.toContain('leak@example.com')
  })
  it('does not deliver the boundary event twice, but does deliver a later change to it', () => {
    const boundary = { updatedMin: '2026-11-21T09:00:00.000Z', ids: ['e2'] }
    const again = parseCalendarEvents([ev({ id: 'e2', updated: '2026-11-21T09:00:00.000Z' })], 'primary', boundary)
    expect(again.events).toHaveLength(0)
    const changed = parseCalendarEvents([ev({ id: 'e2', updated: '2026-11-21T09:30:00.000Z' })], 'primary', boundary)
    expect(changed.events).toHaveLength(1)
  })
  it('skips cancelled events unless asked, and still moves the cursor past them', async () => {
    fake(() => ({ body: { items: [ev({ id: 'gone', status: 'cancelled', updated: '2026-11-21T08:00:00.000Z' })] } }))
    const skipped = await provider.poll(ctx(), {}, cursor)
    expect(skipped.events).toEqual([])
    expect(skipped.nextCursor).toEqual({ updatedMin: '2026-11-21T08:00:00.000Z', ids: [] })
    const included = await provider.poll(ctx(), { includeCancelled: true }, cursor)
    expect(included.events).toHaveLength(1)
    expect((included.events[0].payload as { cancelled: boolean }).cancelled).toBe(true)
  })
  it('classifies failures', async () => {
    fake(() => ({ status: 401, body: {} }))
    await expect(provider.poll(ctx(), {}, cursor)).rejects.toMatchObject({ kind: 'auth' })
    fake(() => ({ status: 404, body: {} }))
    await expect(provider.poll(ctx(), {}, cursor)).rejects.toMatchObject({ kind: 'permanent' })
    fake(() => ({ status: 429, body: {} }))
    await expect(provider.poll(ctx(), {}, cursor)).rejects.toMatchObject({ kind: 'rate_limited' })
    await expect(provider.poll(ctx(), { calendarId: 'bad id!' }, cursor)).rejects.toMatchObject({ kind: 'permanent' })
    await expect(provider.poll(ctx(), {}, { updatedMin: 'garbage' })).rejects.toMatchObject({ kind: 'permanent' })
    await expect(provider.poll(ctx({}), {}, null)).rejects.toMatchObject({ kind: 'auth' })
  })
})
