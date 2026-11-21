// Supabase "new row" event trigger provider.
//
// GET {site}/rest/v1/{table}?select=*&order=created_at.desc&limit=50
// returns rows newest-first (PostgREST sorts by created_at desc). We use
// the row id (from the `id` column, string or numeric) as the cursor — the
// API returns newest-first so we reverse the page to deliver oldest-first
// and skip the id we have already seen. The site URL comes from the
// credential's `site` field; the table name comes from the trigger config.
// Auth uses both `apikey` and `Authorization: Bearer` headers (the
// PostgREST convention).
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the table's existing rows.
//
// Payload: row id, created_at, and the row's columns. Never carries the
// Supabase service-role key.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const MAX_ROW_BYTES = 8 * 1024

export interface SupabaseTriggerConfig {
  table: string
}

export interface SupabaseCursor {
  lastId: string
}

function supabaseSite(ctx: { auth: Record<string, unknown> }): string {
  const site = String((ctx.auth as Record<string, unknown>).site || (ctx.auth as Record<string, unknown>).siteUrl || (ctx.auth as Record<string, unknown>).url || '')
  return site ? site.replace(/\/+$/, '') : ''
}

/** Parse a Supabase rows-list response (PostgREST array) against the cursor. Exported for tests. */
export function parseSupabaseRowsResponse(
  body: unknown,
  cursor: SupabaseCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; row: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const rawId = row.id
    const id = typeof rawId === 'string' ? rawId : (typeof rawId === 'number' ? String(rawId) : '')
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    candidates.push({ id, row })
  }
  // PostgREST returned newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const row = candidate.row
    // Strip the api key and service role patterns defensively; copy only safe columns.
    const safe: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(row)) {
      if (/^(apikey|api_key|service_role|password|secret|authorization)$/i.test(key)) continue
      safe[key] = value
    }
    // Bound the payload: a Supabase row can be a JSON blob far bigger than the
    // 64 KB triggerData column. Hard-cap by stringifying then dropping on overflow.
    let payload: Record<string, unknown> = { ...safe, id: candidate.id, createdAt: safe.created_at ?? safe.createdAt ?? null }
    if (Buffer.byteLength(JSON.stringify(payload) ?? '', 'utf8') > MAX_ROW_BYTES) {
      payload = { id: candidate.id, createdAt: safe.created_at ?? null, truncated: true }
    }
    events.push({
      id: candidate.id,
      payload,
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const supabaseEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || ctx.auth.accessToken || (ctx.auth as Record<string, unknown>).service_role || '')
    if (!apiKey) throw new EventTriggerPollError('auth', 'Supabase credential has no api key', 401)
    const base = supabaseSite(ctx)
    if (!base) throw new EventTriggerPollError('permanent', 'Supabase trigger needs the site URL on the credential (set "site")')

    const table = typeof config.table === 'string' ? config.table.trim() : ''
    if (!table) throw new EventTriggerPollError('permanent', 'Supabase trigger needs a table name')

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${base}/rest/v1/${encodeURIComponent(table)}?select=*&order=created_at.desc&limit=50`, {
      method: 'GET',
      headers: { apikey: apiKey, Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Supabase', response, body, { notFoundIsPermanent: true })
    const { events } = parseSupabaseRowsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
