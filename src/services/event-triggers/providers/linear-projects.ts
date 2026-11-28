// Linear "new project" event trigger provider.
//
// Linear's GraphQL endpoint exposes the projects connection. We query
// recently created projects and use the project id (uuid string) as the
// cursor.
//
// Baseline (cursor null): read one bounded page, save its newest record ID,
// and emit nothing. The next poll therefore sees only records after creation.
//
// Payload: project id, name, description, state. Never carries the Linear
// API key.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus, getBaselineCursorId } from './shared'

const LINEAR_BASE = 'https://api.linear.app/graphql'
const MAX_STRING_CHARS = 4_000

export interface LinearProjectsCursor {
  lastId: string
}

/** Parse a Linear projects GraphQL response against the cursor. Exported for tests. */
export function parseLinearProjectsResponse(
  body: unknown,
  cursor: LinearProjectsCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown> | null
  if (!data) return { events: [] }
  const projectsConn = data.projects && typeof data.projects === 'object' ? (data.projects as Record<string, unknown>) : null
  if (!projectsConn) return { events: [] }
  const nodes = Array.isArray(projectsConn.nodes) ? (projectsConn.nodes as Record<string, unknown>[]) : []
  const seen = new Set<string>()
  const candidates: { id: string; project: Record<string, unknown> }[] = []
  for (const raw of nodes) {
    if (!raw || typeof raw !== 'object') continue
    const project = raw as Record<string, unknown>
    const id = typeof project.id === 'string'
      ? project.id
      : (typeof project.id === 'number' ? String(project.id) : '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    candidates.push({ id, project })
  }
  // Linear returns projects newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const project = candidate.project
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_STRING_CHARS ? value.slice(0, MAX_STRING_CHARS - 1) + '…' : value
    }
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        name: truncate(project.name),
        description: truncate(project.description),
        state: typeof project.state === 'string' ? project.state : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const linearProjectsEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Linear credential has no API key', 401)

    const baseline = cursor === null || cursor === undefined
    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const query = `query { projects(first: ${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}, orderBy: createdAt) { nodes { id name description state } } }`
    const response = await fetchWithoutRedirects(LINEAR_BASE, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query }),
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Linear', response, body)
    if (baseline) {
      return { events: [], nextCursor: { lastId: getBaselineCursorId(body, ['data', 'projects', 'nodes']) } }
    }
    const { events } = parseLinearProjectsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
