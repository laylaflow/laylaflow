import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Google Calendar connector, OAuth2. Only creates events (scope calendar.events).
 * Calendar API v3: https://developers.google.com/calendar/api/v3/reference/events/insert
 */
const CALENDAR_ID = /^[A-Za-z0-9][A-Za-z0-9._@#-]{0,199}$/
const EMAIL = /^[^\s@,;<>()]{1,64}@[^\s@,;<>()]{1,255}\.[^\s@,;<>()]{2,63}$/
const MAX_ATTENDEES = 50
const SEND_UPDATES = ['all', 'externalOnly', 'none']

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
