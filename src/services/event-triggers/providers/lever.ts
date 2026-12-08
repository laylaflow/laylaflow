// Lever "new candidate" event trigger provider.
//
// GET /v1/candidates?limit=100 returns candidates newest-first (Lever's
// default). We use the candidate id (uuid, but we sort by createdAt
// timestamp) + createdAt as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the org's existing candidates.
//
// Payload: candidate id, name, email addresses, phone numbers, tags,
// createdAt. Never carries the Lever OAuth token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const LEVER_BASE = 'https://api.lever.co/v1'
const MAX_NAME_CHARS = 200

export interface LeverCursor {
  lastCreatedAt: number
  lastId: string
}

/** Parse a Lever candidates-list response against the cursor. Exported for tests. */
export function parseLeverCandidatesResponse(
  body: unknown,
  cursor: LeverCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; createdAtMs: number; candidate: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const candidate = raw as Record<string, unknown>
    const id = typeof candidate.id === 'string' ? candidate.id : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const createdAt = typeof candidate.createdAt === 'number' ? candidate.createdAt : (typeof candidate.created_at === 'string' ? Date.parse(candidate.created_at) : NaN)
    if (!Number.isFinite(createdAt)) continue
    if (createdAt < cursor.lastCreatedAt) continue
    if (createdAt === cursor.lastCreatedAt && cursor.lastId && id === cursor.lastId) continue
    candidates.push({ id, createdAtMs: createdAt, candidate })
  }
  // Oldest first.
  candidates.sort((a, b) => a.createdAtMs - b.createdAtMs)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const cand = candidate.candidate
    const truncate = (value: string): string => value.length > MAX_NAME_CHARS ? value.slice(0, MAX_NAME_CHARS - 1) + '…' : value
    const emails = Array.isArray(cand.emails) ? (cand.emails as Record<string, unknown>[]).map(e => ({
      value: typeof e.value === 'string' ? e.value : '',
      type: typeof e.type === 'string' ? e.type : '',
    })) : []
    const phones = Array.isArray(cand.phones) ? (cand.phones as Record<string, unknown>[]).map(p => ({
      value: typeof p.value === 'string' ? p.value : '',
      type: typeof p.type === 'string' ? p.type : '',
    })) : []
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        name: typeof cand.name === 'string' ? truncate(cand.name) : '',
        emails,
        phones,
        tags: Array.isArray(cand.tags) ? (cand.tags as unknown[]).filter((t): t is string => typeof t === 'string') : [],
        createdAt: typeof cand.createdAt === 'number' ? cand.createdAt : (typeof cand.created_at === 'string' ? cand.created_at : ''),
      },
      cursor: { lastCreatedAt: candidate.createdAtMs, lastId: candidate.id },
    })
  }
  return { events }
}

export const leverEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Lever credential has no OAuth access token', 401)

    // Baseline: cursor at 0 (oldest), nothing fires, nothing is fetched.
    // Lever candidates have monotonic createdAt, so a 0 baseline means the
    // next poll returns every candidate created since the trigger was saved.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastCreatedAt: 0, lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastCreatedAt?: unknown; lastId?: unknown }) : {}
    const lastCreatedAt = typeof parsed.lastCreatedAt === 'number' && Number.isFinite(parsed.lastCreatedAt) ? parsed.lastCreatedAt : null
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''
    if (lastCreatedAt === null) throw new EventTriggerPollError('permanent', 'Stored Lever cursor is unreadable; re-save the trigger to reset it')

    const response = await fetchWithoutRedirects(`${LEVER_BASE}/candidates?limit=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Lever', response, body)
    const { events } = parseLeverCandidatesResponse(body, { lastCreatedAt, lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastCreatedAt, lastId }
    return { events, nextCursor }
  },
}
