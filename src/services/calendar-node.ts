import { runGuardedProviderWrite, type GuardLedger } from './node-executors/guarded-provider-write'
import { executeIntegrationOperation } from './integration-manager'
import type { NodeExecutor, NodeExecutorInput, NodeExecutorOutput } from './node-executor-registry'

/**
 * Workflow node `calendar_event`: create an event on a Google Calendar using a project Google Calendar
 * credential. Node data:
 *   credentialId  a Google Calendar OAuth2 credential of this project
 *   title         the event title (templates allowed)
 *   start, end    ISO 8601 date and time WITH an offset, e.g. 2026-05-12T14:00:00+01:00 or ...Z (templates allowed)
 *   attendees     email addresses, one per line or comma separated, or a list (templates allowed). Optional
 *   description, location   optional text
 *   addMeet       true to add a Google Meet link
 *   sendInvites   false to add attendees without emailing them (default true: Google emails the invitation)
 *   calendarId    optional, "primary" (the connected user's main calendar) by default
 *
 * Creating an event is a write: it is never retried automatically. A date that is not a real date,
 * has no offset, or an end that is not after the start is refused before anything is sent.
 */

const MAX_EVENT_HOURS = 24
const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-](\d{2}):(\d{2}))$/

/** Milliseconds since the epoch for a strict ISO 8601 date and time with an offset, or null. Impossible dates (30 February) are rejected. */
export function parseEventTime(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const m = ISO.exec(value.trim())
  if (!m) return null
  const [year, month, day, hour, minute, second] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number)
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return null
  if (day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null
  if (m[8] !== undefined && (Number(m[8]) > 23 || Number(m[9]) > 59)) return null
  const time = Date.parse(value.trim())
  return Number.isFinite(time) ? time : null
}

/** Email addresses from a list, or from text separated by commas, semicolons, spaces or new lines. */
export function parseAttendees(value: unknown): string[] {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,;]+/) : []
  return items.map(item => String(item ?? '').trim()).filter(Boolean)
}

export interface CalendarDeps { run: typeof executeIntegrationOperation; ledger?: GuardLedger }

const fail = (message: string, code: string, started: number, retryable = false): NodeExecutorOutput => ({
  output: {}, error: { message, code, retryable }, durationMs: Date.now() - started,
})

export function createCalendarExecutor(deps: CalendarDeps): NodeExecutor {
  return {
    type: 'calendar_event',
    async execute(input: NodeExecutorInput): Promise<NodeExecutorOutput> {
      const started = Date.now()
      const { node, orgId, projectId, signal } = input
      const credentialId = String(node.data.credentialId || node.data.credential_id || '')
      if (!credentialId) return fail('Select a Google Calendar connection for this step', 'CALENDAR_CREDENTIAL_REQUIRED', started)
      if (!orgId || !projectId) return fail('Calendar steps need an organization and project context', 'CALENDAR_CONFIG', started)
      const title = typeof node.data.title === 'string' ? node.data.title.trim() : ''
      if (!title) return fail('Enter the event title', 'CALENDAR_CONFIG', started)
      const start = parseEventTime(node.data.start)
      const end = parseEventTime(node.data.end)
      if (start === null) return fail('The start time must be a date and time with an offset, for example 2026-05-12T14:00:00+01:00', 'CALENDAR_CONFIG', started)
      if (end === null) return fail('The end time must be a date and time with an offset, for example 2026-05-12T15:00:00+01:00', 'CALENDAR_CONFIG', started)
      if (end <= start) return fail('The event must end after it starts', 'CALENDAR_CONFIG', started)
      if (end - start > MAX_EVENT_HOURS * 3_600_000) return fail(`An event can last at most ${MAX_EVENT_HOURS} hours`, 'CALENDAR_CONFIG', started)

      const payload = {
        calendar_id: typeof node.data.calendarId === 'string' && node.data.calendarId.trim() ? node.data.calendarId.trim() : 'primary',
        summary: title,
        start: String(node.data.start).trim(),
        end: String(node.data.end).trim(),
        attendees: parseAttendees(node.data.attendees),
        description: typeof node.data.description === 'string' ? node.data.description : '',
        location: typeof node.data.location === 'string' ? node.data.location : '',
        add_meet: node.data.addMeet === true,
        send_updates: node.data.sendInvites === false ? 'none' : 'all',
      }
      const guarded = await runGuardedProviderWrite({ ledger: deps.ledger, input, integration: 'google_calendar', operation: 'create_event', credentialId, payload, started, guarded: true }, () => deps.run(credentialId, 'create_event', payload, signal, { projectId, integrationId: 'google_calendar', requireValid: true, orgId }))
      if ('refused' in guarded) return guarded.refused
      const result = guarded.result
      if (result.error) return fail(result.error, result.code || 'CALENDAR_PROVIDER_ERROR', started, result.retryable === true)
      const data = (result.data && typeof result.data === 'object' ? result.data : {}) as Record<string, unknown>
      return { output: { eventId: data.eventId ?? null, url: data.url ?? null, meetLink: data.meetLink ?? null, start: data.start ?? null, end: data.end ?? null }, durationMs: Date.now() - started }
    },
  }
}

export const calendarExecutor = createCalendarExecutor({ run: executeIntegrationOperation })
