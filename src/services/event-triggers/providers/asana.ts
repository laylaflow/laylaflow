// Asana "new task" event trigger provider.
//
// GET /api/1.0/tasks?project={projectGid}&limit=100 returns tasks newest-
// first (Asana's default sort is by created_at desc). We use the task gid
// (string, sortable lexicographically because Asana gids are zero-padded
// numeric strings) as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the project's existing tasks.
//
// Payload: task gid, name, completed, assignee gid, due_on, modified_at,
// created_at, project gid. Never carries the personal access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const ASANA_BASE = 'https://app.asana.com/api/1.0'
const SCAN_PAGE_SIZE = 100
const MAX_PAGES = 3
const MAX_NAME_CHARS = 4_000

export interface AsanaTriggerConfig {
  projectGid: string
}

export interface AsanaCursor {
  lastId: string
}

/** Parse a tasks-list response against the cursor. Exported for tests. */
export function parseAsanaTasksResponse(
  body: unknown,
  cursor: AsanaCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; task: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const task = raw as Record<string, unknown>
    const id = typeof task.gid === 'string' ? task.gid : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id <= cursor.lastId) continue
    candidates.push({ id, task })
  }
  // Oldest first (Asana gids are sortable numerically via their lexicographic order because they are zero-padded).
  candidates.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const task = candidate.task
    const name = typeof task.name === 'string' ? task.name : ''
    events.push({
      id: candidate.id,
      payload: {
        gid: candidate.id,
        name: name.length > MAX_NAME_CHARS ? name.slice(0, MAX_NAME_CHARS - 1) + '…' : name,
        completed: Boolean(task.completed),
        assigneeGid: typeof task.assignee === 'string' ? task.assignee : '',
        dueOn: typeof task.due_on === 'string' ? task.due_on : '',
        dueAt: typeof task.due_at === 'string' ? task.due_at : '',
        modifiedAt: typeof task.modified_at === 'string' ? task.modified_at : '',
        createdAt: typeof task.created_at === 'string' ? task.created_at : '',
        projectGid: typeof task.projects === 'object' && Array.isArray(task.projects) && task.projects.length > 0
          ? String((task.projects as Record<string, unknown>[])[0]?.gid || '')
          : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const asanaEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Asana credential has no personal access token', 401)

    const projectGid = typeof config.projectGid === 'string' ? config.projectGid.trim() : ''
    if (!projectGid) throw new EventTriggerPollError('permanent', 'Asana trigger needs a projectGid')

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const rows: Record<string, unknown>[] = []
    let nextOffset: string | undefined = undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({
        limit: String(SCAN_PAGE_SIZE),
        sort: 'created_at',
        opt_fields: 'name,completed,assignee,due_on,due_at,modified_at,created_at,projects.gid',
      })
      if (nextOffset) params.set('offset', nextOffset)
      const response = await fetchWithoutRedirects(`${ASANA_BASE}/projects/${encodeURIComponent(projectGid)}/tasks?${params.toString()}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Asana', response, body, { notFoundIsPermanent: true })
      const pageRows = Array.isArray((body as Record<string, unknown>)?.data) ? ((body as Record<string, unknown>).data as Record<string, unknown>[]) : []
      rows.push(...pageRows)
      nextOffset = typeof (body as Record<string, unknown>)?.next_page === 'object' && (body as Record<string, unknown>).next_page !== null
        ? String(((body as Record<string, unknown>).next_page as Record<string, unknown>).offset || '')
        : undefined
      if (!nextOffset || pageRows.length === 0) break
      if (parseAsanaTasksResponse({ data: rows }, { lastId }).events.length >= EVENT_TRIGGER_MAX_EVENTS_PER_POLL) break
    }
    const { events } = parseAsanaTasksResponse({ data: rows }, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
