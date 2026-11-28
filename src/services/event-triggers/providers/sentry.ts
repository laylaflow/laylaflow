// Sentry "new unresolved issue" event trigger provider.
//
// GET /organizations/{org}/issues/?query=is:unresolved&sort=date_created
// returns issues newest-first. We use the issue id as the cursor —
// Sentry issue ids are unique and sortable by creation order.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the org's existing issues.
//
// Payload: issue id, short id, title, permalink, first seen, last seen, level,
// project slug, status. Never carries auth tokens.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const SENTRY_BASE = 'https://sentry.io/api/0'
const SCAN_PAGE_SIZE = 100
const MAX_PAGES = 3
const MAX_TITLE_CHARS = 4_000

export interface SentryTriggerConfig {
  organizationSlug: string
  /** Optional project filter (slug). */
  project?: string
}

export interface SentryCursor {
  lastId: string
}

/** Parse an issues-list response (newest first) against the cursor. Exported for tests. */
export function parseSentryIssuesResponse(
  body: unknown,
  cursor: SentryCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; firstSeenMs: number; issue: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const issue = raw as Record<string, unknown>
    const id = typeof issue.id === 'string' ? issue.id : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const firstSeen = typeof issue.firstSeen === 'string' ? Date.parse(issue.firstSeen) : NaN
    if (!Number.isFinite(firstSeen)) continue
    candidates.push({ id, firstSeenMs: firstSeen, issue })
  }
  // Oldest first: chronological delivery, one cursor write per event.
  candidates.sort((a, b) => a.firstSeenMs - b.firstSeenMs)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const issue = candidate.issue
    const project = issue.project && typeof issue.project === 'object' ? (issue.project as Record<string, unknown>) : {}
    const title = typeof issue.title === 'string' ? issue.title : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        shortId: typeof issue.shortId === 'string' ? issue.shortId : '',
        title: title.length > MAX_TITLE_CHARS ? title.slice(0, MAX_TITLE_CHARS - 1) + '…' : title,
        permalink: typeof issue.permalink === 'string' ? issue.permalink : '',
        level: typeof issue.level === 'string' ? issue.level : '',
        status: typeof issue.status === 'string' ? issue.status : '',
        firstSeen: typeof issue.firstSeen === 'string' ? issue.firstSeen : '',
        lastSeen: typeof issue.lastSeen === 'string' ? issue.lastSeen : '',
        count: typeof issue.count === 'string' ? issue.count : '',
        projectSlug: typeof project.slug === 'string' ? project.slug : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const sentryEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Sentry credential has no auth token', 401)

    const org = typeof config.organizationSlug === 'string' ? config.organizationSlug.trim() : ''
    if (!org) throw new EventTriggerPollError('permanent', 'Sentry trigger needs an organizationSlug')

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const rows: unknown[] = []
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({
        query: 'is:unresolved',
        sort: 'date_created',
        per_page: String(SCAN_PAGE_SIZE),
      })
      if (typeof config.project === 'string' && config.project.trim()) params.set('statsPeriod', '14d')
      const response = await fetchWithoutRedirects(`${SENTRY_BASE}/organizations/${encodeURIComponent(org)}/issues/?${params.toString()}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Sentry', response, body, { notFoundIsPermanent: true })
      const pageRows = Array.isArray(body) ? body : []
      rows.push(...pageRows)
      if (pageRows.length === 0 || pageRows.length < SCAN_PAGE_SIZE) break
      if (parseSentryIssuesResponse(rows, { lastId }).events.length >= EVENT_TRIGGER_MAX_EVENTS_PER_POLL) break
    }
    const { events } = parseSentryIssuesResponse(rows, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
