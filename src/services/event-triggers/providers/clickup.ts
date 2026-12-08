// ClickUp "new task" event trigger provider.
//
// GET /v2/list/{list_id}/task?order_by=created&reverse=true returns tasks
// newest-first. We use the task id (string numeric, sortable) as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the list's existing tasks.
//
// Payload: task id, name, status, assignees, due_date, url, date_created.
// Never carries the ClickUp personal token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const CLICKUP_BASE = 'https://api.clickup.com/v2'
const MAX_NAME_CHARS = 4_000

export interface ClickUpTriggerConfig {
  listId: string
}

export interface ClickUpCursor {
  lastId: string
}

/** Parse a ClickUp tasks-list response against the cursor. Exported for tests. */
export function parseClickUpTasksResponse(
  body: unknown,
  cursor: ClickUpCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const tasks = (body && typeof body === 'object' ? (body as Record<string, unknown>).tasks : null) as Record<string, unknown>[] | null
  if (!Array.isArray(tasks)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: bigint; task: Record<string, unknown> }[] = []
  for (const raw of tasks) {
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
    const status = task.status && typeof task.status === 'object' ? (task.status as Record<string, unknown>) : {}
    const assignees = Array.isArray(task.assignees) ? (task.assignees as Record<string, unknown>[]).map(a => ({
      id: typeof a.id === 'number' ? a.id : null,
      username: typeof a.username === 'string' ? a.username : '',
    })) : []
    const name = typeof task.name === 'string' ? task.name : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        name: name.length > MAX_NAME_CHARS ? name.slice(0, MAX_NAME_CHARS - 1) + '…' : name,
        status: typeof status.status === 'string' ? status.status : '',
        statusColor: typeof status.color === 'string' ? status.color : '',
        assignees,
        dueDate: typeof task.due_date === 'string' ? task.due_date : '',
        url: typeof task.url === 'string' ? task.url : '',
        dateCreated: typeof task.date_created === 'string' ? task.date_created : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const clickupEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'ClickUp credential has no API token', 401)

    const listId = typeof config.listId === 'string' ? config.listId.trim() : ''
    if (!listId || !/^\d{1,30}$/.test(listId)) {
      throw new EventTriggerPollError('permanent', 'ClickUp trigger needs a numeric listId')
    }

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${CLICKUP_BASE}/list/${encodeURIComponent(listId)}/task?order_by=created&reverse=true&page=0`, {
      method: 'GET',
      headers: { Authorization: token, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('ClickUp', response, body, { notFoundIsPermanent: true })
    const { events } = parseClickUpTasksResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
