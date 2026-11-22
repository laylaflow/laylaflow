/**
 * Shared Google Calendar event helpers used by the connector operations and the polling trigger.
 * Whitelisted fields only: nothing from the raw API response reaches a workflow except what is listed here.
 */

export const CALENDAR_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._@#-]{0,199}$/
export const CALENDAR_EVENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,1024}$/
export const CALENDAR_EMAIL_PATTERN = /^[^\s@,;<>()]{1,64}@[^\s@,;<>()]{1,255}\.[^\s@,;<>()]{2,63}$/
const MAX_TEXT = 4_000
const MAX_ATTENDEES_OUT = 50

export const isCalendarId = (value: unknown): value is string =>
  typeof value === 'string' && (value === 'primary' || CALENDAR_ID_PATTERN.test(value))

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const clip = (v: string, max = MAX_TEXT): string => (v.length > max ? v.slice(0, max - 1) + '…' : v)

/** Calendar sends dateTime for timed events and date for all-day events. */
const when = (v: unknown): string => {
  const o = obj(v)
  return str(o.dateTime) || str(o.date)
}

export function mapCalendarEvent(raw: unknown, calendarId?: string): Record<string, unknown> {
  const e = obj(raw)
  const attendees = (Array.isArray(e.attendees) ? e.attendees : []).slice(0, MAX_ATTENDEES_OUT).map(a => {
    const row = obj(a)
    return { email: str(row.email), responseStatus: str(row.responseStatus), self: row.self === true }
  })
  return {
    id: str(e.id),
    calendarId: calendarId ?? '',
    status: str(e.status),
    summary: clip(str(e.summary), 1000),
    description: clip(str(e.description)),
    location: clip(str(e.location), 1000),
    start: when(e.start),
    end: when(e.end),
    allDay: Boolean(obj(e.start).date && !obj(e.start).dateTime),
    url: str(e.htmlLink),
    meetLink: str(e.hangoutLink) || null,
    organizer: str(obj(e.organizer).email),
    attendees,
    attendeeCount: Array.isArray(e.attendees) ? e.attendees.length : 0,
    recurringEventId: str(e.recurringEventId),
    created: str(e.created),
    updated: str(e.updated),
  }
}
