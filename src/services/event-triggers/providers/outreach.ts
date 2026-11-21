// Outreach "new prospect" event trigger provider.
//
// GET /api/v2/prospects?page[size]=N&sort=-createdAt returns prospects
// newest-first (Outreach is a JSON:API service; the response is
// `{ data: [{ id, type, attributes, relationships }] }`). We use the
// prospect id (numeric string, sortable) as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the workspace's existing prospects.
//
// Payload: prospect id, first/last name, email addresses, company name,
// created at. Never carries the Outreach OAuth token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus } from './shared'

const OUTREACH_BASE = 'https://api.outreach.io'
const MAX_NAME_CHARS = 200

export interface OutreachCursor {
  lastId: string
}

/** Parse an Outreach prospects-list response (JSON:API) against the cursor. Exported for tests. */
export function parseOutreachProspectsResponse(
  body: unknown,
  cursor: OutreachCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>()
  const candidates: { id: string; numericId: number; prospect: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const prospect = raw as Record<string, unknown>
    const id = typeof prospect.id === 'string' ? prospect.id : (typeof prospect.id === 'number' ? String(prospect.id) : '')
    if (!id || seen.has(id)) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    seen.add(id)

    candidates.push({ id, numericId, prospect })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const prospect = candidate.prospect
    const attributes = prospect.attributes && typeof prospect.attributes === 'object' ? (prospect.attributes as Record<string, unknown>) : {}
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_NAME_CHARS ? value.slice(0, MAX_NAME_CHARS - 1) + '…' : value
    }
    const emails = Array.isArray(attributes.emails) ? (attributes.emails as unknown[]).filter((e): e is Record<string, unknown> => e !== null && typeof e === 'object') : []
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        firstName: truncate(attributes.firstName ?? attributes.first_name),
        lastName: truncate(attributes.lastName ?? attributes.last_name),
        companyName: truncate(attributes.company ?? attributes.company_name),
        emails: emails.map(e => typeof e.email === 'string' ? e.email : (typeof e.value === 'string' ? e.value : '')),
        createdAt: typeof attributes.createdAt === 'string' ? attributes.createdAt : (typeof attributes.created_at === 'string' ? attributes.created_at : ''),
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const outreachEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Outreach credential has no OAuth access token', 401)

    const baseline = cursor === null || cursor === undefined

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const allProspects: Record<string, unknown>[] = []
    let nextUrl = `${OUTREACH_BASE}/api/v2/prospects?page%5Bsize%5D=1000&count=false&sort=-createdAt`
    let foundCursor = !lastId
    for (let page = 0; page < (baseline ? 1 : 20) && nextUrl; page++) {
      const parsedUrl = new URL(nextUrl)
      if (parsedUrl.origin !== OUTREACH_BASE || parsedUrl.pathname !== '/api/v2/prospects') {
        throw new EventTriggerPollError('server', 'Outreach returned an unexpected pagination URL')
      }
      const response = await fetchWithoutRedirects(parsedUrl.toString(), {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.api+json', 'Content-Type': 'application/vnd.api+json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Outreach', response, body, { notFoundIsPermanent: true })
      const root = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
      const data = Array.isArray(root.data) ? root.data as Record<string, unknown>[] : []
      allProspects.push(...data)
      if (lastId && data.some(item => item && String(item.id) === lastId)) {
        foundCursor = true
        break
      }
      const links = root.links && typeof root.links === 'object' ? root.links as Record<string, unknown> : {}
      nextUrl = typeof links.next === 'string' ? links.next : ''
      if (baseline) break
    }

    if (!baseline && lastId && !foundCursor && nextUrl) {
      throw new EventTriggerPollError('server', 'Outreach prospect backlog exceeds the bounded pagination window; retrying without advancing the cursor')
    }
    const { events } = parseOutreachProspectsResponse({ data: allProspects }, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
