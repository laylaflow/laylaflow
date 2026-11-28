// BambooHR "new employee" event trigger provider.
//
// GET /v1/employees/directory returns the company directory of employees.
// We use the employee id (numeric, sortable) as the cursor — new employees
// get higher ids.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the directory's existing employees.
//
// Payload: employee id, displayName, jobTitle, department, location, workEmail.
// Never carries the BambooHR API key or subdomain.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { vendorSubdomain } from '@/services/connectors/host-safety'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const MAX_FIELD_CHARS = 200

export interface BambooHRCursor {
  lastId: string
}

function bamboohrBase(ctx: { auth: Record<string, unknown> }): string {
  // The subdomain is spliced into the URL path, so it must be a single DNS label (no '/', '..', '?', '#').
  const subdomain = vendorSubdomain((ctx.auth as Record<string, unknown>).site || (ctx.auth as Record<string, unknown>).subdomain || '')
  return subdomain ? `https://api.bamboohr.com/api/gateway.php/${subdomain}/v1` : ''
}

/** Parse a BambooHR directory response against the cursor. Exported for tests. */
export function parseBambooHREmployeesResponse(
  body: unknown,
  cursor: BambooHRCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  // BambooHR's directory response is: { employees: [{ id: '1', fields: { displayName: '...', ... } }, ...] }
  // or { employees: [{ id: '1', displayName: '...', ... }] } depending on the API version.
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).employees : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; employee: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const employee = raw as Record<string, unknown>
    const id = typeof employee.id === 'string' ? employee.id : (typeof employee.id === 'number' ? String(employee.id) : '')
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    candidates.push({ id, numericId, employee })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const employee = candidate.employee
    // Handle both shapes: employee.fields.X or employee.X
    const fields = employee.fields && typeof employee.fields === 'object' ? (employee.fields as Record<string, unknown>) : employee
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_FIELD_CHARS ? value.slice(0, MAX_FIELD_CHARS - 1) + '…' : value
    }
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        displayName: truncate(fields.displayName),
        jobTitle: truncate(fields.jobTitle),
        department: truncate(fields.department),
        location: truncate(fields.location),
        workEmail: truncate(fields.workEmail),
        workPhone: truncate(fields.workPhone),
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const bambooHrEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
    if (!apiKey) throw new EventTriggerPollError('auth', 'BambooHR credential has no API key', 401)
    const base = bamboohrBase(ctx)
    if (!base) throw new EventTriggerPollError('permanent', 'BambooHR trigger needs the subdomain on the credential (set "site")')

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${base}/employees/directory`, {
      method: 'GET',
      headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:x`).toString('base64'), Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('BambooHR', response, body, { notFoundIsPermanent: true })
    const { events } = parseBambooHREmployeesResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
