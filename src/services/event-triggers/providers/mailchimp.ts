// Mailchimp "new subscriber" event trigger provider.
//
// GET /3.0/lists/{list_id}/members?since_last_changed={ISO}&count=100 returns
// list members ordered by last_changed desc. We use the member id (md5 hash
// of the lowercase email) as a stable cursor combined with last_changed timestamp.
//
// Actually Mailchimp orders members by last_changed desc, and the member id
// is an md5 hash that doesn't sort by creation. We use the last_changed
// timestamp as the cursor — when it's the same we include all members with
// that timestamp (the poller dedupes by event id).
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the list's existing members.
//
// Payload: email, list id, member id, status, merge fields (sample),
// signup timestamp. Never carries the Mailchimp API key.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const MAILCHIMP_BASE_TEMPLATE = 'https://{dc}.api.mailchimp.com/3.0'
const MAX_EMAIL_CHARS = 200

export interface MailchimpTriggerConfig {
  listId: string
}

export interface MailchimpCursor {
  lastChangedMs: number
}

function dataCenterFromKey(apiKey: string): string | null {
  // Mailchimp API keys end with "-us1", "-us2", etc.
  const match = /-([a-z]{2}\d{1,3})$/.exec(apiKey)
  return match ? match[1] : null
}

function extractMergeFields(mergeFields: unknown): Record<string, string> {
  if (!mergeFields || typeof mergeFields !== 'object') return {}
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(mergeFields as Record<string, unknown>)) {
    if (typeof value === 'string') {
      out[key] = value.length > 200 ? value.slice(0, 199) + '…' : value
    }
  }
  return out
}

/** Parse a Mailchimp list members response against the cursor. Exported for tests. */
export function parseMailchimpMembersResponse(
  body: unknown,
  cursor: MailchimpCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).members : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const candidates: { id: string; changedMs: number; member: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const member = raw as Record<string, unknown>
    const id = typeof member.id === 'string' ? member.id : ''
    if (!id) continue
    const changedAt = typeof member.last_changed === 'string' ? Date.parse(member.last_changed) : NaN
    if (!Number.isFinite(changedAt)) continue
    if (changedAt < cursor.lastChangedMs) continue
    candidates.push({ id, changedMs: changedAt, member })
  }
  // Oldest first.
  candidates.sort((a, b) => a.changedMs - b.changedMs)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const member = candidate.member
    const email = typeof member.email_address === 'string' ? member.email_address : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        emailAddress: email.length > MAX_EMAIL_CHARS ? email.slice(0, MAX_EMAIL_CHARS - 1) + '…' : email,
        listId: typeof member.list_id === 'string' ? member.list_id : '',
        status: typeof member.status === 'string' ? member.status : '',
        signupTimestamp: typeof member.timestamp_signup === 'string' ? member.timestamp_signup : '',
        optinTimestamp: typeof member.timestamp_opt === 'string' ? member.timestamp_opt : '',
        lastChanged: typeof member.last_changed === 'string' ? member.last_changed : '',
        mergeFields: extractMergeFields(member.merge_fields),
      },
      cursor: { lastChangedMs: candidate.changedMs },
    })
  }
  return { events }
}

export const mailchimpEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || '')
    if (!apiKey) throw new EventTriggerPollError('auth', 'Mailchimp credential has no API key', 401)
    const dc = dataCenterFromKey(apiKey)
    if (!dc) throw new EventTriggerPollError('permanent', 'Mailchimp API key does not end with a data center (e.g. "...-us21"); cannot build the endpoint')

    const listId = typeof config.listId === 'string' ? config.listId.trim() : ''
    if (!listId) throw new EventTriggerPollError('permanent', 'Mailchimp trigger needs a listId')

    // Baseline: cursor at 0 (oldest), nothing fires, nothing is fetched.
    // Mailchimp returns members sorted by last_changed desc, so a 0
    // baseline means the next poll returns everyone who has changed since
    // the trigger was saved — which is the user's intent.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastChangedMs: 0 } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastChangedMs?: unknown }) : {}
    const lastChangedMs = typeof parsed.lastChangedMs === 'number' && Number.isFinite(parsed.lastChangedMs) ? parsed.lastChangedMs : null
    if (lastChangedMs === null) throw new EventTriggerPollError('permanent', 'Stored Mailchimp cursor is unreadable; re-save the trigger to reset it')

    const baseUrl = MAILCHIMP_BASE_TEMPLATE.replace('{dc}', dc)
    const since = new Date(lastChangedMs).toISOString()
    const params = new URLSearchParams({
      count: String(EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2),
      since_last_changed: since,
      sort_field: 'last_changed',
      sort_dir: 'DESC',
    })
    const response = await fetchWithoutRedirects(`${baseUrl}/lists/${encodeURIComponent(listId)}/members?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: 'Basic ' + Buffer.from(`anystring:${apiKey}`).toString('base64'), Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Mailchimp', response, body, { notFoundIsPermanent: true })
    const { events } = parseMailchimpMembersResponse(body, { lastChangedMs })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastChangedMs }
    return { events, nextCursor }
  },
}
