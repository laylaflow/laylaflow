// Klaviyo "new profile" event trigger provider.
//
// GET /api/profiles/?page[size]=100 returns profiles newest-first (Klaviyo's
// default sort is by created desc). We use the profile id (string) as the
// cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the account's existing profiles.
//
// Payload: profile id, email, phone, first/last name, created timestamp.
// Never carries the Klaviyo private API key.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const KLAVIYO_BASE = 'https://a.klaviyo.com/api'
const KLAVIYO_REVISION = '2024-10-15'
const MAX_FIELD_CHARS = 200

export interface KlaviyoCursor {
  lastId: string
}

/** Parse a Klaviyo profiles-list response against the cursor. Exported for tests. */
export function parseKlaviyoProfilesResponse(
  body: unknown,
  cursor: KlaviyoCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; createdAtMs: number; profile: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const profile = raw as Record<string, unknown>
    const id = typeof profile.id === 'string' ? profile.id : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const attributes = profile.attributes && typeof profile.attributes === 'object' ? (profile.attributes as Record<string, unknown>) : {}
    const createdAtStr = typeof attributes.created === 'string' ? attributes.created : ''
    const createdAtMs = createdAtStr ? Date.parse(createdAtStr) : Date.now() // Fallback for profiles without created timestamp.
    candidates.push({ id, createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : Date.now(), profile })
  }
  // Oldest first by createdAt.
  candidates.sort((a, b) => a.createdAtMs - b.createdAtMs)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const profile = candidate.profile
    const attributes = profile.attributes && typeof profile.attributes === 'object' ? (profile.attributes as Record<string, unknown>) : {}
    const email = typeof attributes.email === 'string' ? attributes.email : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        email: email.length > MAX_FIELD_CHARS ? email.slice(0, MAX_FIELD_CHARS - 1) + '…' : email,
        phone: typeof attributes.phone_number === 'string' ? attributes.phone_number : '',
        firstName: typeof attributes.first_name === 'string' ? attributes.first_name : '',
        lastName: typeof attributes.last_name === 'string' ? attributes.last_name : '',
        organization: typeof attributes.organization === 'string' ? attributes.organization : '',
        title: typeof attributes.title === 'string' ? attributes.title : '',
        created: typeof attributes.created === 'string' ? attributes.created : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const klaviyoEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Klaviyo credential has no private API key', 401)

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${KLAVIYO_BASE}/profiles/?page[size]=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}`, {
      method: 'GET',
      headers: { Authorization: `Klaviyo-API-Key ${token}`, Accept: 'application/json', revision: KLAVIYO_REVISION },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Klaviyo', response, body)
    const { events } = parseKlaviyoProfilesResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
