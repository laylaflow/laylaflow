// Shared "new since" cursor for providers that can only filter by time, not by an ever-growing id.
//
// The cursor is the time of the last delivered item plus the ids already delivered at that exact time, so two items
// with the same timestamp are neither lost nor repeated. Providers ask for items at or after the cursor time and this
// picks the unseen ones, oldest first. A re-delivery would be harmless anyway (each event id runs at most once), the
// seen list only keeps polls cheap and the cursor honest.

import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'

export interface WindowCursor { since: number; seen: string[] }

const MAX_SEEN = 50

export function parseWindowCursor(raw: unknown, fallbackNow: number = Date.now()): WindowCursor {
  const value = raw && typeof raw === 'object' ? raw as { since?: unknown; seen?: unknown } : {}
  return {
    since: typeof value.since === 'number' && Number.isFinite(value.since) ? value.since : fallbackNow,
    seen: Array.isArray(value.seen) ? value.seen.filter((id): id is string => typeof id === 'string').slice(-MAX_SEEN) : [],
  }
}

export function startWindowCursor(now: number = Date.now()): WindowCursor { return { since: now, seen: [] } }

/** Unseen rows at or after the cursor, oldest first, capped to one poll's batch; each carries the cursor after it. */
export function pickFresh<T>(
  rows: T[],
  cursor: WindowCursor,
  timeOf: (row: T) => number | null,
  idOf: (row: T) => string | null,
  toPayload: (row: T) => Record<string, unknown>,
): { id: string; payload: Record<string, unknown>; cursor: unknown }[] {
  const seen = new Set(cursor.seen)
  const fresh: { row: T; at: number; id: string }[] = []
  const unique = new Set<string>()
  for (const row of rows) {
    const at = timeOf(row)
    const id = idOf(row)
    if (at === null || id === null || unique.has(id)) continue
    if (at < cursor.since || (at === cursor.since && seen.has(id))) continue
    unique.add(id)
    fresh.push({ row, at, id })
  }
  fresh.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const out: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  let since = cursor.since
  let ids = [...cursor.seen]
  for (const item of fresh.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)) {
    if (item.at !== since) { since = item.at; ids = [] }
    ids = [...ids, item.id].slice(-MAX_SEEN)
    out.push({ id: item.id, payload: toPayload(item.row), cursor: { since, seen: ids } })
  }
  return out
}

export const toMs = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value) {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

export const str = (value: unknown, max = 2000): string => (typeof value === 'string' ? (value.length > max ? value.slice(0, max - 1) + '…' : value) : '')
