// Todoist "new task" event trigger provider.
//
// GET /rest/v2/tasks?project_id={projectId} returns active tasks newest-first
// (Todoist's default sort is by created order desc). We use the task id
// (string numeric, sortable) as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the project's existing tasks.
//
// Payload: task id, content, project id, section id, priority, url, created_at.
// Never carries the Todoist API token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const TODOIST_BASE = 'https://api.todoist.com/rest/v2'
const MAX_CONTENT_CHARS = 4_000

export interface TodoistTriggerConfig {
  /** Optional project filter — only fire on tasks added to this project. */
  projectId?: string
}

export interface TodoistCursor {
  lastId: string
}

/** Parse a Todoist tasks-list response against the cursor. Exported for tests. */
export function parseTodoistTasksResponse(
  body: unknown,
  cursor: TodoistCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: bigint; task: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const task = raw as Record<string, unknown>
    const id = typeof task.id === 'string' ? task.id : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    let numericId: bigint
    try { numericId = BigInt(id) } catch { continue }
    candidates.push({ id, numericId, task })
  }
  // Oldest first.
  candidates.sort((a, b) => (a.numericId < b.numericId ? -1 : a.numericId > b.numericId ? 1 : 0))
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const task = candidate.task
    const content = typeof task.content === 'string' ? task.content : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        content: content.length > MAX_CONTENT_CHARS ? content.slice(0, MAX_CONTENT_CHARS - 1) + '…' : content,
        projectId: typeof task.project_id === 'string' ? task.project_id : '',
        sectionId: typeof task.section_id === 'string' ? task.section_id : '',
        parentId: typeof task.parent_id === 'string' ? task.parent_id : '',
        priority: typeof task.priority === 'number' ? task.priority : 1,
        url: typeof task.url === 'string' ? task.url : '',
        createdAt: typeof task.created === 'string' ? task.created : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const todoistEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Todoist credential has no API token', 401)

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const projectId = typeof config.projectId === 'string' ? config.projectId.trim() : ''
    const url = projectId
      ? `${TODOIST_BASE}/tasks?project_id=${encodeURIComponent(projectId)}`
      : `${TODOIST_BASE}/tasks`
    const response = await fetchWithoutRedirects(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Todoist', response, body)
    const { events } = parseTodoistTasksResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
