// Notion "new page" (database query) event trigger provider.
//
// POST /v1/databases/{database_id}/query returns the database's pages
// ordered by last_edited_time desc (overridden to sort_direction=ascending
// for the cursor window). We use the page id (uuid string) as the cursor.
// The database_id comes from the trigger config.
//
// Baseline (cursor null): read one bounded page, save its newest record ID,
// and emit nothing. The next poll therefore sees only records after creation.
//
// Payload: page id, url, title, parent id, created_time, last_edited_time.
// Never carries the Notion integration token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { selectEventsAfterCursor, throwForProviderStatus, getBaselineCursorId } from './shared'

const NOTION_BASE = 'https://api.notion.com/v1'
const NOTION_VERSION = '2026-03-11'
const MAX_TITLE_CHARS = 4_000

export interface NotionDatabasesTriggerConfig {
  /** The database id whose pages fire the trigger. */
  databaseId?: string
}

export interface NotionDatabasesCursor {
  lastId: string
}

function extractPageTitle(properties: unknown): string {
  if (!properties || typeof properties !== 'object') return ''
  // Notion stores the title in different property names; pick the first 'title' property we find.
  for (const value of Object.values(properties as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue
    const prop = value as Record<string, unknown>
    if (prop.type !== 'title') continue
    const titleArr = Array.isArray(prop.title) ? (prop.title as Record<string, unknown>[]) : []
    const text = titleArr.map(t => (typeof t.plain_text === 'string' ? t.plain_text : '')).join('')
    if (text) return text
  }
  return ''
}

/** Parse a Notion database-query response against the cursor. Exported for tests. */
export function parseNotionDatabasesResponse(
  body: unknown,
  cursor: NotionDatabasesCursor,
  limit = EVENT_TRIGGER_MAX_EVENTS_PER_POLL,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).results : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>()
  const candidates: { id: string; page: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const page = raw as Record<string, unknown>
    // Only "page" objects fire (databases should never appear in a query response, but be defensive).
    if (page.object && page.object !== 'page') continue
    const id = typeof page.id === 'string' ? page.id : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    candidates.push({ id, page })
  }
  // Notion returns pages newest-first by last_edited_time; reverse to oldest-first so
  // selectEventsAfterCursor can drop anything up to and including the prior cursor.
  candidates.reverse()
  const batch = selectEventsAfterCursor(candidates, cursor.lastId, limit)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const page = candidate.page
    const parent = page.parent && typeof page.parent === 'object' ? (page.parent as Record<string, unknown>) : {}
    const title = extractPageTitle(page.properties)
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        url: typeof page.url === 'string' ? page.url : '',
        title: title.length > MAX_TITLE_CHARS ? title.slice(0, MAX_TITLE_CHARS - 1) + '…' : title,
        parentId: typeof parent.database_id === 'string' ? parent.database_id : (typeof parent.page_id === 'string' ? parent.page_id : ''),
        parentType: typeof parent.type === 'string' ? parent.type : '',
        createdTime: typeof page.created_time === 'string' ? page.created_time : '',
        lastEditedTime: typeof page.last_edited_time === 'string' ? page.last_edited_time : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const notionDatabasesEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Notion credential has no integration token', 401)

    const databaseId = typeof config.databaseId === 'string' ? config.databaseId.trim() : ''
    if (!databaseId) throw new EventTriggerPollError('permanent', 'Notion database trigger needs a databaseId')

    const baseline = cursor === null || cursor === undefined
    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const requestBody = {
      page_size: EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2,
      sort: { direction: 'descending', timestamp: 'last_edited_time' },
    }

    const response = await fetchWithoutRedirects(`${NOTION_BASE}/databases/${encodeURIComponent(databaseId)}/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(requestBody),
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const responseBody = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Notion', response, responseBody, { notFoundIsPermanent: true })
    if (baseline) {
      return { events: [], nextCursor: { lastId: getBaselineCursorId(responseBody, ['results']) } }
    }
    const { events } = parseNotionDatabasesResponse(responseBody, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
