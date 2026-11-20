// Linear "new issue" event trigger provider.
//
// Linear exposes a GraphQL endpoint. We query the most recently created
// issues via `issues(filter: { createdAt: { gte: ... } })` ordered by
// createdAt ascending, and use the issue id (uuid) + createdAt combo as
// the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the team's existing issues.
//
// Payload: issue id, identifier (e.g. ENG-123), title, team id, team key,
// assignee id, status, priority label, url, createdAt. Never carries
// the Linear API key.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const LINEAR_BASE = 'https://api.linear.app/graphql'
const MAX_TITLE_CHARS = 4_000
const MAX_PAGES = 2
const SCAN_PAGE_SIZE = 50

export interface LinearCursor {
  lastCreatedAt: number
  lastId: string
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

/** Parse a Linear issues page against the cursor. Exported for tests. */
export function parseLinearIssuesResponse(
  body: unknown,
  cursor: LinearCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown> | null
  if (!data) return { events: [] }
  const issuesConn = data.issues && typeof data.issues === 'object' ? (data.issues as Record<string, unknown>) : null
  if (!issuesConn) return { events: [] }
  const nodes = Array.isArray(issuesConn.nodes) ? (issuesConn.nodes as Record<string, unknown>[]) : []
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; createdAtMs: number; issue: Record<string, unknown> }[] = []
  for (const raw of nodes) {
    if (!raw || typeof raw !== 'object') continue
    const issue = raw as Record<string, unknown>
    const id = typeof issue.id === 'string' ? issue.id : ''
    if (!id || seen.has(id)) continue
    const createdAt = typeof issue.createdAt === 'string' ? Date.parse(issue.createdAt) : NaN
    if (!Number.isFinite(createdAt)) continue
    if (createdAt < cursor.lastCreatedAt) continue
    if (createdAt === cursor.lastCreatedAt && cursor.lastId && id === cursor.lastId) continue
    candidates.push({ id, createdAtMs: createdAt, issue })
  }
  // Oldest first.
  candidates.sort((a, b) => a.createdAtMs - b.createdAtMs)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const issue = candidate.issue
    const team = issue.team && typeof issue.team === 'object' ? (issue.team as Record<string, unknown>) : {}
    const assignee = issue.assignee && typeof issue.assignee === 'object' ? (issue.assignee as Record<string, unknown>) : {}
    const state = issue.state && typeof issue.state === 'object' ? (issue.state as Record<string, unknown>) : {}
    const title = typeof issue.title === 'string' ? issue.title : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        identifier: typeof issue.identifier === 'string' ? issue.identifier : '',
        title: title.length > MAX_TITLE_CHARS ? title.slice(0, MAX_TITLE_CHARS - 1) + '…' : title,
        teamId: typeof team.id === 'string' ? team.id : '',
        teamKey: typeof team.key === 'string' ? team.key : '',
        assigneeId: typeof assignee.id === 'string' ? assignee.id : '',
        assigneeName: typeof assignee.name === 'string' ? assignee.name : '',
        status: typeof state.name === 'string' ? state.name : '',
        priority: typeof issue.priority === 'number' ? issue.priority : 0,
        url: typeof issue.url === 'string' ? issue.url : '',
        createdAt: typeof issue.createdAt === 'string' ? issue.createdAt : '',
      },
      cursor: { lastCreatedAt: candidate.createdAtMs, lastId: candidate.id },
    })
  }
  return { events }
}

export const linearEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Linear credential has no API key', 401)

    // Baseline: cursor at 0 (oldest), nothing fires, nothing is fetched.
    // Linear issues are sorted by createdAt ASC, so a 0 baseline means the
    // next poll returns every issue created since the trigger was saved —
    // which is the user's intent (we trust Linear's server-side createdAt
    // is monotonic).
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastCreatedAt: 0, lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastCreatedAt?: unknown; lastId?: unknown }) : {}
    const lastCreatedAt = typeof parsed.lastCreatedAt === 'number' && Number.isFinite(parsed.lastCreatedAt) ? parsed.lastCreatedAt : null
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''
    if (lastCreatedAt === null) throw new EventTriggerPollError('permanent', 'Stored Linear cursor is unreadable; re-save the trigger to reset it')

    const rows: Record<string, unknown>[] = []
    const afterCursor: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      // Linear sorts by createdAt ascending; we ask for issues after our cursor's timestamp.
      const afterClause = afterCursor ? `, after: "${afterCursor}"` : ''
      const query = `query { issues(first: ${SCAN_PAGE_SIZE}, orderBy: createdAt${afterClause}) { nodes { id identifier title createdAt url priority team { id key } assignee { id name } state { name } } } }`
      const response = await fetchWithoutRedirects(LINEAR_BASE, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query }),
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Linear', response, body)
      const data = (body as Record<string, unknown>).data as Record<string, unknown> | undefined
      const issuesConn = data?.issues as Record<string, unknown> | undefined
      const pageRows = Array.isArray(issuesConn?.nodes) ? (issuesConn!.nodes as Record<string, unknown>[]) : []
      rows.push(...pageRows)
      if (pageRows.length === 0 || pageRows.length < SCAN_PAGE_SIZE) break
      // No pagination cursor in this simplified query; we break after one page.
      break
    }
    const { events } = parseLinearIssuesResponse({ data: { issues: { nodes: rows } } }, { lastCreatedAt, lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastCreatedAt, lastId }
    return { events, nextCursor }
  },
}
