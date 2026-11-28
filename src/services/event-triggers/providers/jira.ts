// Jira Cloud "new issue" event trigger provider.
//
// GET /rest/api/3/search?jql=ORDER BY created DESC&maxResults=100 returns
// issues newest-first. We use the issue id (numeric, sortable) as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the project's existing issues.
//
// Payload: issue id, key, summary, project key, status name, assignee,
// reporter, created. Never carries the Jira API token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const JIRA_BASE = 'https://api.atlassian.com'
const SCAN_PAGE_SIZE = 100
const MAX_PAGES = 3
const MAX_SUMMARY_CHARS = 4_000

export interface JiraTriggerConfig {
  /** Cloud id (e.g. "0c0c0c0c-aaaa-bbbb-cccc-ddddeeeeffff"). Required — Jira's REST API is /ex/jira/{cloudId}/rest/api/3 */
  cloudId: string
  /** Optional JQL filter, e.g. "project = ENG". Combined with the ORDER BY clause. */
  jql?: string
}

export interface JiraCursor {
  lastId: string
}

/** Parse a search response against the cursor. Exported for tests. */
export function parseJiraIssuesResponse(
  body: unknown,
  cursor: JiraCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const issues = (body && typeof body === 'object' ? (body as Record<string, unknown>).issues : null) as Record<string, unknown>[] | null
  if (!Array.isArray(issues)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; issue: Record<string, unknown> }[] = []
  for (const raw of issues) {
    if (!raw || typeof raw !== 'object') continue
    const issue = raw as Record<string, unknown>
    const id = typeof issue.id === 'string' ? issue.id : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    candidates.push({ id, numericId, issue })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const issue = candidate.issue
    const fields = issue.fields && typeof issue.fields === 'object' ? (issue.fields as Record<string, unknown>) : {}
    const status = fields.status && typeof fields.status === 'object' ? (fields.status as Record<string, unknown>) : {}
    const assignee = fields.assignee && typeof fields.assignee === 'object' ? (fields.assignee as Record<string, unknown>) : {}
    const reporter = fields.reporter && typeof fields.reporter === 'object' ? (fields.reporter as Record<string, unknown>) : {}
    const project = fields.project && typeof fields.project === 'object' ? (fields.project as Record<string, unknown>) : {}
    const summary = typeof fields.summary === 'string' ? fields.summary : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        key: typeof issue.key === 'string' ? issue.key : '',
        summary: summary.length > MAX_SUMMARY_CHARS ? summary.slice(0, MAX_SUMMARY_CHARS - 1) + '…' : summary,
        projectKey: typeof project.key === 'string' ? project.key : '',
        projectName: typeof project.name === 'string' ? project.name : '',
        statusName: typeof status.name === 'string' ? status.name : '',
        assigneeId: typeof assignee.accountId === 'string' ? assignee.accountId : '',
        assigneeDisplayName: typeof assignee.displayName === 'string' ? assignee.displayName : '',
        reporterId: typeof reporter.accountId === 'string' ? reporter.accountId : '',
        reporterDisplayName: typeof reporter.displayName === 'string' ? reporter.displayName : '',
        created: typeof fields.created === 'string' ? fields.created : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const jiraEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    const email = String(ctx.auth.username || (ctx.auth as Record<string, unknown>).email || '')
    if (!token) throw new EventTriggerPollError('auth', 'Jira credential has no access token', 401)

    const cloudId = typeof config.cloudId === 'string' ? config.cloudId.trim() : ''
    if (!cloudId) throw new EventTriggerPollError('permanent', 'Jira trigger needs a cloudId (your Atlassian cloud id)')

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const rows: Record<string, unknown>[] = []
    for (let page = 0; page < MAX_PAGES; page++) {
      const jqlFilter = typeof config.jql === 'string' && config.jql.trim() ? `(${config.jql.trim()}) AND ` : ''
      const jql = `${jqlFilter}ORDER BY created DESC`
      const params = new URLSearchParams({
        jql,
        maxResults: String(SCAN_PAGE_SIZE),
        fields: 'summary,status,project,assignee,reporter,created',
        startAt: String(page * SCAN_PAGE_SIZE),
      })
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      }
      // If the credential carries an email, use basic auth (email:token).
      if (email) {
        headers.Authorization = 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64')
      }
      const response = await fetchWithoutRedirects(`${JIRA_BASE}/ex/jira/${encodeURIComponent(cloudId)}/rest/api/3/search?${params.toString()}`, {
        method: 'GET',
        headers,
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Jira', response, body, { notFoundIsPermanent: true })
      const pageIssues = Array.isArray((body as Record<string, unknown>)?.issues) ? ((body as Record<string, unknown>).issues as Record<string, unknown>[]) : []
      rows.push(...pageIssues)
      if (pageIssues.length === 0 || pageIssues.length < SCAN_PAGE_SIZE) break
      if (parseJiraIssuesResponse({ issues: rows }, { lastId }).events.length >= EVENT_TRIGGER_MAX_EVENTS_PER_POLL) break
    }
    const { events } = parseJiraIssuesResponse({ issues: rows }, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
