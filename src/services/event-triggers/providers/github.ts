// GitHub "new issue" event trigger provider.
//
// GET /repos/{owner}/{repo}/issues with state=open, sort=created, direction
// (the API's only ordering: newest created first) and since as a pre-filter.
// Pull requests are skipped client-side (the issues API returns them too).
// The cursor is { at: last-seen created_at (ms), ids: issue ids delivered at
// that exact timestamp } — GitHub timestamps are second-granularity, so the id
// set is what keeps same-second ties deterministic.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a new
// trigger never replays the repository's existing issues.
//
// Payload: number, title, user login, labels, html url, body truncated. Never
// tokens or auth headers.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'

const GITHUB_BASE = 'https://api.github.com'
const SCAN_PAGE_SIZE = 100
const MAX_BODY_CHARS = 4_000

export interface GitHubTriggerConfig {
  repo: string
  labels?: string
}

export function parseRepoName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match = /^([A-Za-z0-9][A-Za-z0-9_.-]{0,99})\/([A-Za-z0-9._-]{1,100})$/.exec(value.trim())
  if (!match) return null
  const owner = match[1]
  const repo = match[2]
  if (owner.endsWith('.git')) return null
  if (repo === '.' || repo === '..') return null
  return value.trim()
}

export interface GitHubCursor {
  at: number
  ids: string[]
}

/** Parse an issues-list response against the cursor. Exported for fixture tests — no network here. */
export function parseGitHubIssuesResponse(
  body: unknown,
  cursor: GitHubCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
  const seen = new Set(cursor.ids)

  const candidates: { id: string; numericId: number; createdAtMs: number; issue: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const issue = raw as Record<string, unknown>
    // Pull requests carry a pull_request key — the issues endpoint returns them; skip.
    if (issue.pull_request) continue
    const number = typeof issue.number === 'number' && Number.isSafeInteger(issue.number) ? issue.number : null
    const createdAt = typeof issue.created_at === 'string' ? Date.parse(issue.created_at) : NaN
    if (number === null || !Number.isFinite(createdAt)) continue
    const id = String(number)
    const isNew = createdAt > cursor.at || (createdAt === cursor.at && !seen.has(id))
    if (isNew) candidates.push({ id, numericId: number, createdAtMs: createdAt, issue })
  }

  // Oldest first: chronological delivery, one cursor write per event.
  candidates.sort((a, b) => a.createdAtMs - b.createdAtMs || a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)

  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  const deliveredAt = new Map<number, Set<string>>()
  for (const candidate of batch) {
    let idsAtDate = deliveredAt.get(candidate.createdAtMs)
    if (!idsAtDate) {
      idsAtDate = new Set(candidate.createdAtMs === cursor.at ? new Set(cursor.ids) : [])
      deliveredAt.set(candidate.createdAtMs, idsAtDate)
    }
    idsAtDate.add(candidate.id)
    const labels = Array.isArray(candidate.issue.labels)
      ? (candidate.issue.labels as Record<string, unknown>[]).map(label => (typeof label?.name === 'string' ? label.name : '')).filter(Boolean)
      : []
    const user = candidate.issue.user && typeof candidate.issue.user === 'object' ? (candidate.issue.user as Record<string, unknown>) : {}
    const body = typeof candidate.issue.body === 'string' ? candidate.issue.body : ''
    events.push({
      id: candidate.id,
      payload: {
        number: candidate.numericId,
        title: typeof candidate.issue.title === 'string' ? candidate.issue.title : '',
        userLogin: typeof user.login === 'string' ? user.login : '',
        labels,
        url: typeof candidate.issue.html_url === 'string' ? candidate.issue.html_url : '',
        body: body.length > MAX_BODY_CHARS ? body.slice(0, MAX_BODY_CHARS - 1) + '…' : body,
      },
      cursor: { at: candidate.createdAtMs, ids: [...idsAtDate] },
    })
  }
  return { events }
}

export const githubEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = ctx.auth.accessToken
    if (!token) throw new EventTriggerPollError('auth', 'GitHub credential has no access token', 401)

    const repo = parseRepoName(config.repo)
    if (!repo) throw new EventTriggerPollError('permanent', 'The trigger has no valid GitHub repo (expected "owner/name"); open the node and set one')

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { at: Date.now(), ids: [] } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { at?: unknown; ids?: unknown }) : {}
    const at = typeof parsed.at === 'number' && Number.isFinite(parsed.at) ? parsed.at : null
    if (at === null) throw new EventTriggerPollError('permanent', 'Stored GitHub cursor is unreadable; re-save the trigger to reset it')
    const ids = Array.isArray(parsed.ids) ? parsed.ids.filter((id): id is string => typeof id === 'string') : []

    const params = new URLSearchParams({
      state: 'open',
      sort: 'created',
      direction: 'desc',
      per_page: String(SCAN_PAGE_SIZE),
      since: new Date(at).toISOString(),
    })
    const labels = typeof config.labels === 'string' && config.labels.trim() ? config.labels.trim() : ''
    if (labels) params.set('labels', labels)

    const response = await fetchWithoutRedirects(`${GITHUB_BASE}/repos/${repo}/issues?${params.toString()}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github.v3+json',
        'User-Agent': 'FlowPilot',
      },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    if (response.status === 401 || response.status === 403) {
      throw new EventTriggerPollError('auth', `GitHub rejected the credential (HTTP ${response.status})`, response.status)
    }
    if (response.status === 429) {
      const retryAfter = response.headers.get('retry-after')
      const wait = retryAfter ? ` Retry after ${retryAfter}s.` : ''
      throw new EventTriggerPollError('rate_limited', `GitHub rate limited the poll (HTTP 429).${wait}`, 429)
    }
    if (response.status === 404) {
      throw new EventTriggerPollError('permanent', `GitHub could not find ${repo} (HTTP 404)`, 404)
    }
    if (response.status >= 500) {
      throw new EventTriggerPollError('server', `GitHub server error (HTTP ${response.status})`, response.status)
    }
    if (!response.ok) {
      throw new EventTriggerPollError('permanent', `GitHub issues list failed (HTTP ${response.status})`, response.status)
    }

    const { events } = parseGitHubIssuesResponse(body, { at, ids })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { at, ids }
    return { events, nextCursor }
  },
}
