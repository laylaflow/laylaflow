// Greenhouse "new candidate" event trigger provider.
//
// GET /v1/candidates?per_page=100 returns candidates newest-first. We use
// the candidate id (numeric, sortable) as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the org's existing candidates.
//
// Payload: candidate id, first name, last name, email addresses, phone
// numbers, application ids, created_at. Never carries the Greenhouse API
// key or OAuth token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const GREENHOUSE_BASE = 'https://harvest.greenhouse.io/v1'
const SCAN_PAGE_SIZE = 100
const MAX_PAGES = 3
const MAX_NAME_CHARS = 200

export interface GreenhouseCursor {
  lastId: string
}

/** Parse a Greenhouse candidates-list response against the cursor. Exported for tests. */
export function parseGreenhouseCandidatesResponse(
  body: unknown,
  cursor: GreenhouseCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; candidate: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const candidate = raw as Record<string, unknown>
    const id = typeof candidate.id === 'number' ? String(candidate.id) : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    candidates.push({ id, numericId, candidate })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const cand = candidate.candidate
    const truncate = (value: string): string => value.length > MAX_NAME_CHARS ? value.slice(0, MAX_NAME_CHARS - 1) + '…' : value
    const emails = Array.isArray(cand.email_addresses) ? (cand.email_addresses as Record<string, unknown>[]).map(e => ({
      value: typeof e.value === 'string' ? e.value : '',
      type: typeof e.type === 'string' ? e.type : '',
    })) : []
    const phones = Array.isArray(cand.phone_numbers) ? (cand.phone_numbers as Record<string, unknown>[]).map(p => ({
      value: typeof p.value === 'string' ? p.value : '',
      type: typeof p.type === 'string' ? p.type : '',
    })) : []
    const applications = Array.isArray(cand.applications) ? (cand.applications as Record<string, unknown>[]).map(a => ({
      id: typeof a.id === 'number' ? a.id : null,
      jobId: typeof a.job_id === 'number' ? a.job_id : null,
      stageName: a.stage && typeof a.stage === 'object' && typeof (a.stage as Record<string, unknown>).name === 'string'
        ? (a.stage as Record<string, unknown>).name as string
        : '',
    })) : []
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        firstName: typeof cand.first_name === 'string' ? truncate(cand.first_name) : '',
        lastName: typeof cand.last_name === 'string' ? truncate(cand.last_name) : '',
        emails,
        phones,
        applications,
        createdAt: typeof cand.created_at === 'string' ? cand.created_at : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const greenhouseEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
    const token = String(ctx.auth.accessToken || '')
    if (!apiKey && !token) throw new EventTriggerPollError('auth', 'Greenhouse credential has no API key or OAuth token', 401)

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const rows: Record<string, unknown>[] = []
    for (let page = 0; page < MAX_PAGES; page++) {
      const headers = token
        ? { Authorization: `Bearer ${token}`, Accept: 'application/json' }
        : { Authorization: 'Basic ' + Buffer.from(`${apiKey}:`).toString('base64'), Accept: 'application/json' }
      const response = await fetchWithoutRedirects(`${GREENHOUSE_BASE}/candidates?per_page=${SCAN_PAGE_SIZE}&page=${page + 1}`, {
        method: 'GET',
        headers,
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Greenhouse', response, body)
      const pageRows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
      rows.push(...pageRows)
      if (pageRows.length === 0 || pageRows.length < SCAN_PAGE_SIZE) break
      if (parseGreenhouseCandidatesResponse(rows, { lastId }).events.length >= EVENT_TRIGGER_MAX_EVENTS_PER_POLL) break
    }
    const { events } = parseGreenhouseCandidatesResponse(rows, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
