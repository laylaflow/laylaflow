import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'
import { clampPageSize } from './pagination'
import { CALENDAR_EVENT_ID_PATTERN, CALENDAR_EMAIL_PATTERN, isCalendarId, mapCalendarEvent } from '@/services/google-calendar-event'

/**
 * Google Calendar connector, OAuth2. Create, list, get, update and delete events (scope calendar.events) and
 * look up free/busy time (scope calendar.freebusy).
 * Calendar API v3: https://developers.google.com/calendar/api/v3/reference/events
 */
const CALENDAR_ID = /^[A-Za-z0-9][A-Za-z0-9._@#-]{0,199}$/
const EMAIL = /^[^\s@,;<>()]{1,64}@[^\s@,;<>()]{1,255}\.[^\s@,;<>()]{2,63}$/
const MAX_ATTENDEES = 50
const SEND_UPDATES = ['all', 'externalOnly', 'none']


const CAL = 'https://www.googleapis.com/calendar/v3'
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

function isValidIsoDateTime(value: string): boolean {
  if (!ISO_WITH_OFFSET.test(value) || !Number.isFinite(Date.parse(value))) return false
  const match = /^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.\\d+)?)?(Z|[+-](\\d{2}):(\\d{2}))$/.exec(value)
  if (!match) return false
  const [, year, month, day, hour, minute, second = '0', , offsetHour = '0', offsetMinute = '0'] = match
  const y = Number(year), m = Number(month), d = Number(day)
  return m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate()
    && Number(hour) <= 23 && Number(minute) <= 59 && Number(second) <= 59
    && Number(offsetHour) <= 23 && Number(offsetMinute) <= 59
}

type CalResult = { ok: true; data: Record<string, unknown>; status: number } | { ok: false; response: ConnectorResponse }

/** One Calendar API call; maps Google's error body to a readable message and the shared retry fields. */
async function calendarCall(ctx: ConnectorContext, url: string, init: { method: string; body?: unknown }): Promise<CalResult> {
  const token = ctx.auth.accessToken
  if (!token) return { ok: false, response: { data: null, error: 'Google OAuth2 access token is required' } }
  try {
    const response = await fetchWithoutRedirects(url, {
      method: init.method,
      headers: { Authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: ctx.signal ?? AbortSignal.timeout(30000),
    })
    const raw = response.status === 204 ? {} : await readBoundedJson<unknown>(response)
    const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
    if (!response.ok) {
      const err = data.error && typeof data.error === 'object' ? data.error as Record<string, unknown> : {}
      return { ok: false, response: { data: null, error: typeof err.message === 'string' && err.message ? `Google Calendar: ${err.message}` : `Google Calendar API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')), ...(response.status === 410 ? { code: 'GONE' } : {}) } }
    }
    return { ok: true, data, status: response.status }
  } catch (err) {
    return { ok: false, response: { data: null, error: err instanceof Error ? err.message : 'Google Calendar request failed' } }
  }
}

function calendarIdOf(input: Record<string, unknown>): { id: string } | { error: string } {
  const id = input.calendar_id === undefined || input.calendar_id === '' ? 'primary' : input.calendar_id
  return isCalendarId(id) ? { id } : { error: 'calendar_id must be "primary" or a calendar ID such as name@group.calendar.google.com' }
}

function sendUpdatesOf(input: Record<string, unknown>): string {
  return typeof input.send_updates === 'string' && SEND_UPDATES.includes(input.send_updates) ? input.send_updates : 'all'
}

function parseAttendees(value: unknown): { attendees: Array<{ email: string }> } | { error: string } {
  if (!Array.isArray(value)) return { error: 'attendees must be a list of email addresses' }
  if (value.length > MAX_ATTENDEES) return { error: `At most ${MAX_ATTENDEES} attendees` }
  const attendees: Array<{ email: string }> = []
  for (const item of value) {
    const email = typeof item === 'string' ? item.trim() : ''
    if (!CALENDAR_EMAIL_PATTERN.test(email)) return { error: `"${String(item).slice(0, 60)}" is not a valid email address` }
    attendees.push({ email })
  }
  return { attendees }
}

const googleCalendarConnector: ConnectorDefinition = {
  key: 'google_calendar',
  name: 'Google Calendar',
  operations: {
    create_event: {
      name: 'Create Event',
      description: 'Create an event on a calendar, optionally inviting people and adding a Google Meet link. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken
        if (!token) return { data: null, error: 'Google OAuth2 access token is required' }

        const calendarId = input.calendar_id === undefined || input.calendar_id === '' ? 'primary' : input.calendar_id
        if (typeof calendarId !== 'string' || !(calendarId === 'primary' || CALENDAR_ID.test(calendarId))) return { data: null, error: 'calendar_id must be "primary" or a calendar address' }
        const summary = typeof input.summary === 'string' ? input.summary.trim() : ''
        if (!summary) return { data: null, error: 'The event needs a title' }
        const start = typeof input.start === 'string' ? input.start.trim() : ''
        const end = typeof input.end === 'string' ? input.end.trim() : ''
        if (!start || !end) return { data: null, error: 'start and end are required' }
        if (!isValidIsoDateTime(start) || !isValidIsoDateTime(end)) return { data: null, error: 'start and end must be valid ISO 8601 date-times with an offset' }
        if (Date.parse(end) <= Date.parse(start)) return { data: null, error: 'end must be after start' }

        const attendeeInput = input.attendees === undefined || input.attendees === null || input.attendees === '' ? [] : input.attendees
        if (!Array.isArray(attendeeInput)) return { data: null, error: 'attendees must be a list of email addresses' }
        if (attendeeInput.length > MAX_ATTENDEES) return { data: null, error: `At most ${MAX_ATTENDEES} attendees` }
        const attendees: Array<{ email: string }> = []
        for (const item of attendeeInput) {
          const email = typeof item === 'string' ? item.trim() : ''
          if (!EMAIL.test(email)) return { data: null, error: `"${String(item).slice(0, 60)}" is not a valid email address` }
          attendees.push({ email })
        }
        const sendUpdates = typeof input.send_updates === 'string' && SEND_UPDATES.includes(input.send_updates) ? input.send_updates : 'all'

        const event: Record<string, unknown> = { summary: summary.slice(0, 1000), start: { dateTime: start }, end: { dateTime: end } }
        if (typeof input.description === 'string' && input.description.trim()) event.description = input.description.slice(0, 8000)
        if (typeof input.location === 'string' && input.location.trim()) event.location = input.location.trim().slice(0, 1000)
        if (attendees.length) event.attendees = attendees
        const withMeet = input.add_meet === true
        if (withMeet) event.conferenceData = { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } }

        const params = new URLSearchParams({ sendUpdates, conferenceDataVersion: withMeet ? '1' : '0' })
        try {
          const response = await fetchWithoutRedirects(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(event),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const raw = await readBoundedJson<unknown>(response)
          const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
          if (!response.ok) {
            const err = data.error && typeof data.error === 'object' ? data.error as Record<string, unknown> : {}
            return { data: null, error: typeof err.message === 'string' && err.message ? `Google Calendar: ${err.message}` : `Google Calendar API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const startOut = data.start && typeof data.start === 'object' ? (data.start as Record<string, unknown>).dateTime : null
          const endOut = data.end && typeof data.end === 'object' ? (data.end as Record<string, unknown>).dateTime : null
          return { data: { eventId: data.id, url: data.htmlLink, meetLink: data.hangoutLink ?? null, status: data.status, start: startOut ?? start, end: endOut ?? end } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Google Calendar request failed' }
        }
      },
    },
    list_events: {
      name: 'List Events',
      description: 'List events on a calendar, optionally between two times or matching a search text',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const cal = calendarIdOf(input)
        if ('error' in cal) return { data: null, error: cal.error }
        const params = new URLSearchParams({ maxResults: String(clampPageSize(input.max_results, { fallback: 50, max: 250 })), singleEvents: input.single_events === false ? 'false' : 'true' })
        if (params.get('singleEvents') === 'true') params.set('orderBy', 'startTime')
        for (const [key, param] of [['time_min', 'timeMin'], ['time_max', 'timeMax']] as const) {
          const value = input[key]
          if (value === undefined || value === '') continue
          if (typeof value !== 'string' || !isValidIsoDateTime(value.trim())) return { data: null, error: `${key} must be a valid ISO 8601 time with an offset such as 2026-11-22T09:00:00Z` }
          params.set(param, value.trim())
        }
        if (input.time_min !== undefined && input.time_max !== undefined && Date.parse(String(input.time_max)) <= Date.parse(String(input.time_min))) return { data: null, error: 'time_max must be after time_min' }
        if (typeof input.query === 'string' && input.query.trim()) params.set('q', input.query.trim().slice(0, 500))
        if (typeof input.page_token === 'string' && input.page_token) params.set('pageToken', input.page_token)
        const r = await calendarCall(ctx, `${CAL}/calendars/${encodeURIComponent(cal.id)}/events?${params.toString()}`, { method: 'GET' })
        if (!r.ok) return r.response
        const events = (Array.isArray(r.data.items) ? r.data.items : []).map(e => mapCalendarEvent(e, cal.id))
        const nextPageToken = typeof r.data.nextPageToken === 'string' ? r.data.nextPageToken : undefined
        return { data: { events, hasMore: nextPageToken !== undefined, nextPageToken } }
      },
    },
    get_event: {
      name: 'Get Event',
      description: 'Read one event by its ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const cal = calendarIdOf(input)
        if ('error' in cal) return { data: null, error: cal.error }
        const eventId = typeof input.event_id === 'string' ? input.event_id.trim() : ''
        if (!CALENDAR_EVENT_ID_PATTERN.test(eventId)) return { data: null, error: 'event_id is required (letters, digits, - and _)' }
        const r = await calendarCall(ctx, `${CAL}/calendars/${encodeURIComponent(cal.id)}/events/${encodeURIComponent(eventId)}`, { method: 'GET' })
        if (!r.ok) return r.response
        return { data: mapCalendarEvent(r.data, cal.id) }
      },
    },
    update_event: {
      name: 'Update Event',
      description: 'Change fields of an existing event. Attendees, when given, replace the whole guest list. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const cal = calendarIdOf(input)
        if ('error' in cal) return { data: null, error: cal.error }
        const eventId = typeof input.event_id === 'string' ? input.event_id.trim() : ''
        if (!CALENDAR_EVENT_ID_PATTERN.test(eventId)) return { data: null, error: 'event_id is required (letters, digits, - and _)' }
        const patch: Record<string, unknown> = {}
        if (typeof input.summary === 'string') {
          if (!input.summary.trim()) return { data: null, error: 'The event title cannot be empty' }
          patch.summary = input.summary.trim().slice(0, 1000)
        }
        if (typeof input.description === 'string') patch.description = input.description.slice(0, 8000)
        if (typeof input.location === 'string') patch.location = input.location.trim().slice(0, 1000)
        for (const key of ['start', 'end'] as const) {
          const value = input[key]
          if (value === undefined || value === '') continue
          if (typeof value !== 'string' || !ISO_WITH_OFFSET.test(value.trim())) return { data: null, error: `${key} must be an ISO 8601 time with an offset such as 2026-11-22T09:00:00Z` }
          patch[key] = { dateTime: value.trim() }
        }
        if (input.attendees !== undefined && input.attendees !== null && input.attendees !== '') {
          const parsed = parseAttendees(input.attendees)
          if ('error' in parsed) return { data: null, error: parsed.error }
          patch.attendees = parsed.attendees
        }
        if (Object.keys(patch).length === 0) return { data: null, error: 'Give at least one field to change (summary, description, location, start, end or attendees)' }
        const params = new URLSearchParams({ sendUpdates: sendUpdatesOf(input) })
        const r = await calendarCall(ctx, `${CAL}/calendars/${encodeURIComponent(cal.id)}/events/${encodeURIComponent(eventId)}?${params.toString()}`, { method: 'PATCH', body: patch })
        if (!r.ok) return r.response
        return { data: { ...mapCalendarEvent(r.data, cal.id), updatedFields: Object.keys(patch) } }
      },
    },
    delete_event: {
      name: 'Delete Event',
      description: 'Delete an event and, by default, notify its guests. Destructive and cannot be undone — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const cal = calendarIdOf(input)
        if ('error' in cal) return { data: null, error: cal.error }
        const eventId = typeof input.event_id === 'string' ? input.event_id.trim() : ''
        if (!CALENDAR_EVENT_ID_PATTERN.test(eventId)) return { data: null, error: 'event_id is required (letters, digits, - and _)' }
        const params = new URLSearchParams({ sendUpdates: sendUpdatesOf(input) })
        const r = await calendarCall(ctx, `${CAL}/calendars/${encodeURIComponent(cal.id)}/events/${encodeURIComponent(eventId)}?${params.toString()}`, { method: 'DELETE' })
        // 410 means it was already deleted: a retried delete is still a success.
        if (!r.ok) return r.response.code === 'GONE' ? { data: { eventId, deleted: true, alreadyDeleted: true } } : r.response
        return { data: { eventId, deleted: true, alreadyDeleted: false } }
      },
    },
    free_busy: {
      name: 'Check Free/Busy',
      description: 'Find the busy time ranges of one or more calendars between two times',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const timeMin = typeof input.time_min === 'string' ? input.time_min.trim() : ''
        const timeMax = typeof input.time_max === 'string' ? input.time_max.trim() : ''
        if (!isValidIsoDateTime(timeMin) || !isValidIsoDateTime(timeMax)) return { data: null, error: 'time_min and time_max are required valid ISO 8601 times with an offset' }
        if (Date.parse(timeMax) <= Date.parse(timeMin)) return { data: null, error: 'time_max must be after time_min' }
        const idsInput = input.calendar_ids === undefined || input.calendar_ids === '' ? ['primary'] : input.calendar_ids
        if (!Array.isArray(idsInput) || idsInput.length === 0 || idsInput.length > 20 || !idsInput.every(isCalendarId)) return { data: null, error: 'calendar_ids must be a list of 1 to 20 calendar IDs (or "primary")' }
        const r = await calendarCall(ctx, `${CAL}/freeBusy`, { method: 'POST', body: { timeMin, timeMax, items: idsInput.map(id => ({ id })) } })
        if (!r.ok) return r.response
        const calendars = r.data.calendars && typeof r.data.calendars === 'object' ? r.data.calendars as Record<string, Record<string, unknown>> : {}
        const result = Object.entries(calendars).map(([calendarId, c]) => ({
          calendarId,
          busy: (Array.isArray(c?.busy) ? c.busy as Array<Record<string, unknown>> : []).map(b => ({ start: String(b.start ?? ''), end: String(b.end ?? '') })),
          error: Array.isArray(c?.errors) && c.errors.length ? String((c.errors[0] as Record<string, unknown>).reason ?? 'error') : null,
        }))
        return { data: { timeMin, timeMax, calendars: result, isFree: result.every(c => !c.error && c.busy.length === 0) } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    if (!ctx.auth.accessToken) return false
    try {
      const response = await fetchWithoutRedirects('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${ctx.auth.accessToken}` },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('google_calendar', probeError)
      return false
    }
  },
}

export default googleCalendarConnector
