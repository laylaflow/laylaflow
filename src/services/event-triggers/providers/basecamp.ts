// Basecamp "new to-do" event trigger provider.
//
// GET /{accountId}/buckets/{projectId}/todolists/{todolistId}/todos.json
// returns to-dos newest-first (Basecamp's default). We use the to-do id
// (numeric, sortable) as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the to-do list's existing to-dos.
//
// Payload: to-do id, content, due_on, assignee ids, completed, created_at.
// Never carries the Basecamp OAuth access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const BASECAMP_BASE = 'https://3.basecampapi.com'
const MAX_CONTENT_CHARS = 4_000

export interface BasecampTriggerConfig {
  accountId: string
  projectId: string
  todolistId: string
}

export interface BasecampCursor {
  lastId: string
}

/** Parse a Basecamp to-dos-list response against the cursor. Exported for tests. */
export function parseBasecampTodosResponse(
  body: unknown,
  cursor: BasecampCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; todo: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const todo = raw as Record<string, unknown>
    const id = typeof todo.id === 'number' ? String(todo.id) : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    candidates.push({ id, numericId, todo })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const todo = candidate.todo
    const content = typeof todo.content === 'string' ? todo.content : ''
    const assignees = Array.isArray(todo.assignees) ? (todo.assignees as Record<string, unknown>[]).map(a => ({
      id: typeof a.id === 'number' ? a.id : null,
      name: typeof a.name === 'string' ? a.name : '',
    })) : []
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        content: content.length > MAX_CONTENT_CHARS ? content.slice(0, MAX_CONTENT_CHARS - 1) + '…' : content,
        dueOn: typeof todo.due_on === 'string' ? todo.due_on : '',
        completed: Boolean(todo.completed),
        createdAt: typeof todo.created_at === 'string' ? todo.created_at : '',
        bucketId: (todo.bucket && typeof todo.bucket === 'object' && typeof (todo.bucket as Record<string, unknown>).id === 'number')
          ? String((todo.bucket as Record<string, unknown>).id) : '',
        todolistId: (todo.parent && typeof todo.parent === 'object' && typeof (todo.parent as Record<string, unknown>).id === 'number')
          ? String((todo.parent as Record<string, unknown>).id) : '',
        assignees,
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const basecampEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Basecamp credential has no OAuth access token', 401)

    const accountId = String((ctx.auth as Record<string, unknown>).accountId || (ctx.auth as Record<string, unknown>).account_id || config.accountId || '')
    if (!accountId) throw new EventTriggerPollError('permanent', 'Basecamp trigger needs an accountId')
    const projectId = typeof config.projectId === 'string' ? config.projectId.trim() : ''
    if (!projectId) throw new EventTriggerPollError('permanent', 'Basecamp trigger needs a projectId')
    const todolistId = typeof config.todolistId === 'string' ? config.todolistId.trim() : ''
    if (!todolistId) throw new EventTriggerPollError('permanent', 'Basecamp trigger needs a todolistId')

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${BASECAMP_BASE}/${encodeURIComponent(accountId)}/buckets/${encodeURIComponent(projectId)}/todolists/${encodeURIComponent(todolistId)}/todos.json`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Basecamp', response, body, { notFoundIsPermanent: true })
    const { events } = parseBasecampTodosResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
