// PostHog "new event" event trigger provider.
//
// GET /api/projects/{project_id}/events returns events newest-first as a
// bare array. We use the event id (uuid string) as the cursor; the
// project_id comes from the trigger config.
//
// Baseline (cursor null): read one bounded page, save its newest record ID,
// and emit nothing. The next poll therefore sees only records after creation.
//
// Payload: event id, event, distinctId, timestamp. Never carries the
// PostHog personal API key.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus, getBaselineCursorId } from './shared'

const POSTHOG_BASE = 'https://app.posthog.com'
const MAX_STRING_CHARS = 200

export interface PosthogTriggerConfig {
  /** The PostHog project id whose events fire the trigger. */
  projectId?: string | number
}

export interface PosthogCursor {
  lastId: string
}

/** Parse a PostHog events-list response against the cursor. Exported for tests. */
export function parsePosthogEventsResponse(
  body: unknown,
  cursor: PosthogCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const events = Array.isArray(body) ? body as Record<string, unknown>[] : []
  const seen = new Set<string>()
  const candidates: { id: string; event: Record<string, unknown> }[] = []
  for (const raw of events) {
    if (!raw || typeof raw !== 'object') continue
    const event = raw as Record<string, unknown>
    const id = typeof event.uuid === 'string'
      ? event.uuid
      : (typeof event.id === 'string' ? event.id : (typeof event.uuid === 'number' ? String(event.uuid) : ''))
    if (!id || seen.has(id)) continue
    seen.add(id)
    candidates.push({ id, event })
  }
  // PostHog returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const out: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const event = candidate.event
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_STRING_CHARS ? value.slice(0, MAX_STRING_CHARS - 1) + '…' : value
    }
    out.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        event: truncate(event.event),
        distinctId: typeof event.distinct_id === 'string'
          ? event.distinct_id
          : (typeof event.distinctId === 'string' ? event.distinctId : ''),
        timestamp: typeof event.timestamp === 'string' ? event.timestamp : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events: out }
}

export const posthogEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'PostHog credential has no personal API key', 401)

    const projectIdRaw = (config as PosthogTriggerConfig).projectId
    const projectId = typeof projectIdRaw === 'string'
      ? projectIdRaw.trim()
      : (typeof projectIdRaw === 'number' && Number.isFinite(projectIdRaw) ? String(projectIdRaw) : '')
    if (!projectId) throw new EventTriggerPollError('permanent', 'PostHog trigger needs a projectId')

    const baseline = cursor === null || cursor === undefined
    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const params = new URLSearchParams({ limit: String(EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2) })
    const response = await fetchWithoutRedirects(`${POSTHOG_BASE}/api/projects/${encodeURIComponent(projectId)}/events?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('PostHog', response, body, { notFoundIsPermanent: true })
    if (baseline) {
      return { events: [], nextCursor: { lastId: getBaselineCursorId(body, [], 'uuid') } }
    }
    const { events } = parsePosthogEventsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
