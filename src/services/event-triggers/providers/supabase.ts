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

import { safeFetch } from '@/lib/safe-fetch'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus } from './shared'

const MAX_ROW_BYTES = 8 * 1024
const SENSITIVE_FIELD = /(api.?key|access.?token|refresh.?token|token|secret|password|authorization|credential|private.?key|service.?role)/i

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
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
  const seen = new Set<string>()
  const candidates: { id: string; row: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const rawId = row.id
    const id = typeof rawId === 'string' ? rawId : (typeof rawId === 'number' ? String(rawId) : '')
    if (!id || seen.has(id)) continue
    seen.add(id)

    candidates.push({ id, row })
  }
  // PostgREST returned newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const row = candidate.row
    // Recursively remove common secret-bearing field names, including secrets
    // nested inside JSON/JSONB columns. The Supabase service key is never part
    // of the payload, even when a user table stores it in an unexpected column.
    const redact = (value: unknown, depth = 0): unknown => {
      if (depth > 8) return '[truncated]'
      if (Array.isArray(value)) return value.slice(0, 100).map(item => redact(item, depth + 1))
      if (!value || typeof value !== 'object') return value
      const result: Record<string, unknown> = {}
      for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
        if (SENSITIVE_FIELD.test(key)) continue
        result[key] = redact(nested, depth + 1)
      }
      return result
    }
    const safe = redact(row) as Record<string, unknown>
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
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(table)) {
      throw new EventTriggerPollError('permanent', 'Supabase trigger needs a valid table name (letters, numbers, and underscores only)')
    }
    let siteUrl: URL
    try {
      siteUrl = new URL(base)
      if (siteUrl.protocol !== 'https:' || siteUrl.pathname !== '/' || siteUrl.search || siteUrl.hash || siteUrl.username || siteUrl.password || (siteUrl.port && siteUrl.port !== '443')) {
        throw new Error('invalid Supabase project URL')
      }
    } catch {
      throw new EventTriggerPollError('permanent', 'Supabase trigger site must be a public HTTPS project URL without a path, query, or port')
    }

    const baseline = cursor === null || cursor === undefined

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const allRows: Record<string, unknown>[] = []
    let offset = 0
    let foundCursor = !lastId
    let lastPageWasFull = false
    for (let page = 0; page < (baseline ? 1 : 20); page++) {
      const requestUrl = new URL(`/rest/v1/${encodeURIComponent(table)}?select=*&order=created_at.desc&limit=1000&offset=${offset}`, siteUrl).toString()
      const response = await safeFetch(requestUrl, {
        method: 'GET',
        headers: { apikey: apiKey, Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Supabase', response, body, { notFoundIsPermanent: true })
      const rows = Array.isArray(body) ? body as Record<string, unknown>[] : []
      allRows.push(...rows)
      if (lastId && rows.some(row => row && String(row.id) === lastId)) {
        foundCursor = true
        break
      }
      lastPageWasFull = rows.length >= 1000
      if (baseline || !lastPageWasFull) break
      offset += 1000
    }

    if (!baseline && lastId && !foundCursor && lastPageWasFull) {
      throw new EventTriggerPollError('server', 'Supabase row backlog exceeds the bounded pagination window; retrying without advancing the cursor')
    }
    const { events } = parseSupabaseRowsResponse(allRows, { lastId }, baseline ? Number.POSITIVE_INFINITY : undefined)
    if (baseline) {
      return { events: [], nextCursor: events.length > 0 ? events[events.length - 1].cursor : { lastId } }
    }
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
