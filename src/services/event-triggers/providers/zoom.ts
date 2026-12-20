// Zoom "new cloud recording" event trigger provider.
//
// GET /v2/users/{userId}/recordings?from=YYYY-MM-DD&to=YYYY-MM-DD&page_size=300
//
// Why per user: Zoom's account-wide recordings endpoint needs a "master" scope that Server-to-Server OAuth apps often
// cannot be given, and `me` is not a user for such an app. The per-user endpoint works with the `recording:read:admin`
// scope. With no `userId` configured the trigger lists the account's active users (scope `user:read:admin`, first 50)
// and reads each one's recordings; with `userId` (a Zoom user id or email) it reads only that user.
//
// A recording shows up in Zoom's list some time AFTER its meeting ends (processing), and the list is filtered by the
// meeting's START date, so a time cursor would miss late arrivals. Instead the cursor remembers the recordings already
// delivered inside a rolling two-day window and any unseen one in the window is new.
//
// Baseline (cursor null): list the window once and mark everything already there as seen; nothing fires.
// Payload: meeting uuid and id, topic, host id and email, start time, duration, file types, recording count, total size, share link.
// Download links are NOT included (they need the Zoom token).

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'
import { str } from './window-cursor'

const API = 'https://api.zoom.us/v2'
const WINDOW_MS = 48 * 3_600_000
const MAX_USERS = 50
const MAX_PAGES_PER_USER = 3
const MAX_SEEN = 500

export interface ZoomCursor { seen: { u: string; e: number }[] }

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {})
const dayUtc = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

export function parseZoomCursor(raw: unknown): ZoomCursor {
  const list = record(raw).seen
  const seen = Array.isArray(list)
    ? list.filter((item): item is { u: string; e: number } => typeof record(item).u === 'string' && typeof record(item).e === 'number' && Number.isFinite(record(item).e)).slice(-MAX_SEEN)
    : []
  return { seen }
}

/** Start of the rolling window: midnight UTC of the day 48 hours back (Zoom filters by date only). */
export const zoomWindowStart = (now: number): number => Date.parse(`${dayUtc(now - WINDOW_MS)}T00:00:00Z`)

interface Recording { uuid: string; endedAt: number; payload: Record<string, unknown> }

/** One Zoom recordings-list response to normalised recordings. Exported for tests. */
export function parseZoomRecordings(body: unknown, hostEmail = ''): Recording[] {
  const meetings = record(body).meetings
  if (!Array.isArray(meetings)) return []
  const out: Recording[] = []
  for (const raw of meetings) {
    const meeting = record(raw)
    const uuid = typeof meeting.uuid === 'string' ? meeting.uuid : ''
    if (!uuid) continue
    const files = Array.isArray(meeting.recording_files) ? meeting.recording_files.map(record) : []
    const startedAt = Date.parse(String(meeting.start_time || ''))
    const duration = typeof meeting.duration === 'number' && Number.isFinite(meeting.duration) ? meeting.duration : 0
    const fileEnds = files.map(file => Date.parse(String(file.recording_end || ''))).filter(Number.isFinite)
    const endedAt = fileEnds.length > 0 ? Math.max(...fileEnds) : (Number.isFinite(startedAt) ? startedAt + duration * 60_000 : NaN)
    if (!Number.isFinite(endedAt)) continue
    out.push({
      uuid, endedAt,
      payload: {
        uuid, meetingId: meeting.id === undefined ? '' : String(meeting.id), topic: str(meeting.topic), hostId: str(meeting.host_id), hostEmail: str(hostEmail),
        startTime: str(meeting.start_time), durationMinutes: duration,
        fileTypes: [...new Set(files.map(file => str(file.file_type)).filter(Boolean))],
        recordingCount: typeof meeting.recording_count === 'number' ? meeting.recording_count : files.length,
        totalSizeBytes: typeof meeting.total_size === 'number' ? meeting.total_size : null,
        shareUrl: str(meeting.share_url),
      },
    })
  }
  return out
}

function failure(response: Response, body: unknown, what: string, scope: string): never {
  const data = record(body)
  // Zoom answers a token that lacks the scope with 401 + code 4711. That is a setup mistake, not a bad credential.
  if (response.status === 401 && (data.code === 4711 || /scope/i.test(String(data.message || '')))) {
    throw new EventTriggerPollError('permanent', `Zoom app is missing the ${scope} scope needed to ${what}. Add it to your Server-to-Server OAuth app and activate it.`, 401)
  }
  throwForProviderStatus('Zoom', response, body)
  throw new EventTriggerPollError('permanent', `Zoom request failed (HTTP ${response.status})`, response.status)
}

const headers = (token: string) => ({ Authorization: `Bearer ${token}`, Accept: 'application/json' })

async function listUsers(token: string, signal: AbortSignal | undefined): Promise<{ id: string; email: string }[]> {
  const users: { id: string; email: string }[] = []
  let next = ''
  for (let page = 0; page < 3 && users.length < MAX_USERS; page++) {
    const query = new URLSearchParams({ status: 'active', page_size: String(MAX_USERS) })
    if (next) query.set('next_page_token', next)
    const response = await fetchWithoutRedirects(`${API}/users?${query}`, { method: 'GET', headers: headers(token), signal: signal ?? AbortSignal.timeout(20_000) })
    const body = await readBoundedJson<unknown>(response)
    if (!response.ok) failure(response, body, 'list your account users', 'user:read:admin')
    for (const raw of Array.isArray(record(body).users) ? record(body).users as unknown[] : []) {
      const user = record(raw)
      if (typeof user.id === 'string' && user.id) users.push({ id: user.id, email: typeof user.email === 'string' ? user.email : '' })
    }
    next = typeof record(body).next_page_token === 'string' ? String(record(body).next_page_token) : ''
    if (!next) break
  }
  return users.slice(0, MAX_USERS)
}

async function userRecordings(token: string, user: { id: string; email: string }, from: string, to: string, signal: AbortSignal | undefined): Promise<Recording[]> {
  const out: Recording[] = []
  let next = ''
  for (let page = 0; page < MAX_PAGES_PER_USER; page++) {
    const query = new URLSearchParams({ from, to, page_size: '300' })
    if (next) query.set('next_page_token', next)
    const response = await fetchWithoutRedirects(`${API}/users/${encodeURIComponent(user.id)}/recordings?${query}`, { method: 'GET', headers: headers(token), signal: signal ?? AbortSignal.timeout(20_000) })
    const body = await readBoundedJson<unknown>(response)
    // A user that was deleted or cannot be read must not stop everyone else's recordings.
    if (response.status === 404 || response.status === 400) return out
    if (!response.ok) failure(response, body, 'read cloud recordings', 'recording:read:admin')
    out.push(...parseZoomRecordings(body, user.email))
    next = typeof record(body).next_page_token === 'string' ? String(record(body).next_page_token) : ''
    if (!next) break
  }
  return out
}

/** Recordings in the window not yet delivered, oldest first, and the cursor after each. Exported for tests. */
export function pickNewZoomRecordings(recordings: Recording[], cursor: ZoomCursor, now: number) {
  const known = new Set(cursor.seen.map(item => item.u))
  const unique = new Map<string, Recording>()
  for (const recording of recordings) if (!known.has(recording.uuid) && !unique.has(recording.uuid)) unique.set(recording.uuid, recording)
  const fresh = [...unique.values()].sort((a, b) => a.endedAt - b.endedAt || (a.uuid < b.uuid ? -1 : 1)).slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const floor = zoomWindowStart(now)
  let seen = cursor.seen.filter(item => item.e >= floor)
  return fresh.map(recording => {
    seen = [...seen, { u: recording.uuid, e: recording.endedAt }].slice(-MAX_SEEN)
    return { id: recording.uuid, payload: recording.payload, cursor: { seen } }
  })
}

export const zoomEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Zoom credential has no access token', 401)
    const now = Date.now()
    const only = typeof config.userId === 'string' ? config.userId.trim() : ''
    const users = only ? [{ id: only, email: only.includes('@') ? only : '' }] : await listUsers(token, ctx.signal)
    const from = dayUtc(zoomWindowStart(now))
    const to = dayUtc(now)
    const recordings: Recording[] = []
    for (const user of users) recordings.push(...await userRecordings(token, user, from, to, ctx.signal))

    if (cursor === null || cursor === undefined) {
      const floor = zoomWindowStart(now)
      return { events: [], nextCursor: { seen: recordings.filter(r => r.endedAt >= floor).map(r => ({ u: r.uuid, e: r.endedAt })).slice(-MAX_SEEN) } }
    }
    const state = parseZoomCursor(cursor)
    const events = pickNewZoomRecordings(recordings, state, now)
    return { events, nextCursor: events.length > 0 ? events[events.length - 1].cursor : { seen: state.seen.filter(item => item.e >= zoomWindowStart(now)) } }
  },
}
