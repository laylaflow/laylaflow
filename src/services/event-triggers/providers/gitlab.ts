// GitLab "new merge request" event trigger provider.
//
// GET /projects/{projectId}/merge_requests?state=opened&order_by=created_at&sort=desc
// returns MRs newest-first. We use the MR id (numeric, sortable) as the
// cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the project's existing MRs.
//
// Payload: mr id, iid, title, state, source branch, target branch, url,
// created_at. Never carries the GitLab access token.

import { fetchToPublicHost } from '@/services/connectors/http-client'
import { publicHttpsBaseUrl } from '@/services/connectors/host-safety'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

function gitlabBase(ctx: { auth: Record<string, unknown> }): string {
  const site = String((ctx.auth as Record<string, unknown>).site || (ctx.auth as Record<string, unknown>).url || '')
  if (!site) return 'https://gitlab.com/api/v4'
  const safeBase = publicHttpsBaseUrl(site)
  if (!safeBase) return ''
  return /\/api\/v\d+$/i.test(safeBase) ? safeBase : `${safeBase}/api/v4`
}

export interface GitlabTriggerConfig {
  projectId: string
  /** Optional state filter — default "opened". */
  state?: string
}

export interface GitlabCursor {
  lastId: string
}

/** Parse a GitLab MRs-list response against the cursor. Exported for tests. */
export function parseGitlabMergeRequestsResponse(
  body: unknown,
  cursor: GitlabCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; mr: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const mr = raw as Record<string, unknown>
    const id = typeof mr.id === 'number' ? String(mr.id) : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    candidates.push({ id, numericId, mr })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const mr = candidate.mr
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        iid: typeof mr.iid === 'number' ? mr.iid : null,
        title: typeof mr.title === 'string' ? mr.title : '',
        state: typeof mr.state === 'string' ? mr.state : '',
        sourceBranch: typeof mr.source_branch === 'string' ? mr.source_branch : '',
        targetBranch: typeof mr.target_branch === 'string' ? mr.target_branch : '',
        authorId: typeof mr.author === 'object' && mr.author !== null ? (mr.author as Record<string, unknown>).id : null,
        authorUsername: typeof mr.author === 'object' && mr.author !== null ? (mr.author as Record<string, unknown>).username as string : '',
        url: typeof mr.web_url === 'string' ? mr.web_url : '',
        createdAt: typeof mr.created_at === 'string' ? mr.created_at : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const gitlabEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'GitLab credential has no access token', 401)
    const projectId = typeof config.projectId === 'string' ? config.projectId.trim() : ''
    if (!projectId) throw new EventTriggerPollError('permanent', 'GitLab trigger needs a projectId (numeric or url-encoded path)')
    const state = typeof config.state === 'string' && config.state.trim() ? config.state.trim() : 'opened'

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const url = `${gitlabBase(ctx)}/projects/${encodeURIComponent(projectId)}/merge_requests?per_page=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}&page=1&state=${encodeURIComponent(state)}&order_by=created_at&sort=desc`
    const response = await fetchToPublicHost(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('GitLab', response, body, { notFoundIsPermanent: true })
    const { events } = parseGitlabMergeRequestsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
