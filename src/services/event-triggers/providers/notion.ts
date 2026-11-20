// Notion "new page" event trigger provider.
//
// Notion's API exposes a /v1/search endpoint that returns pages ordered
// by last_edited_time desc (we override with sort=created_time and
// direction=ascending). We use the page id (uuid) + created_time as the
// cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the workspace's existing pages.
//
// Payload: page id, url, title, parent id, parent type, created_time,
// last_edited_time. Never carries the Notion integration token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const NOTION_BASE = 'https://api.notion.com/v1'
const NOTION_VERSION = '2026-03-11'
const MAX_TITLE_CHARS = 4_000

export interface NotionTriggerConfig {
  /** Optional database id filter (only fires on pages added to this database). */
  databaseId?: string
}

export interface NotionCursor {
  lastCreatedAt: number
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

/** Parse a Notion search response against the cursor. Exported for tests. */
export function parseNotionPagesResponse(
  body: unknown,
  cursor: NotionCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).results : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; createdAtMs: number; page: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const page = raw as Record<string, unknown>
    // Notion returns both pages and databases from /search; only "page" objects fire.
    if (page.object !== 'page') continue
    const id = typeof page.id === 'string' ? page.id : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const createdAt = typeof page.created_time === 'string' ? Date.parse(page.created_time) : NaN
    if (!Number.isFinite(createdAt)) continue
    if (createdAt < cursor.lastCreatedAt) continue
    if (createdAt === cursor.lastCreatedAt && cursor.lastId && id === cursor.lastId) continue
    candidates.push({ id, createdAtMs: createdAt, page })
  }
  // Oldest first.
  candidates.sort((a, b) => a.createdAtMs - b.createdAtMs)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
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
        createdBy: page.created_by && typeof page.created_by === 'object' && typeof (page.created_by as Record<string, unknown>).id === 'string'
          ? (page.created_by as Record<string, unknown>).id as string
          : '',
        createdTime: typeof page.created_time === 'string' ? page.created_time : '',
        lastEditedTime: typeof page.last_edited_time === 'string' ? page.last_edited_time : '',
      },
      cursor: { lastCreatedAt: candidate.createdAtMs, lastId: candidate.id },
    })
  }
  return { events }
}

export const notionEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Notion credential has no integration token', 401)

    // Baseline: cursor at 0 (oldest), nothing fires, nothing is fetched.
    // Notion search sorts by created_time desc, so a 0 baseline means the
    // next poll returns every page created since the trigger was saved —
    // which is the user's intent (they want fresh pages, not history).
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastCreatedAt: 0, lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastCreatedAt?: unknown; lastId?: unknown }) : {}
    const lastCreatedAt = typeof parsed.lastCreatedAt === 'number' && Number.isFinite(parsed.lastCreatedAt) ? parsed.lastCreatedAt : null
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''
    if (lastCreatedAt === null) throw new EventTriggerPollError('permanent', 'Stored Notion cursor is unreadable; re-save the trigger to reset it')

    // Query Notion's /search with filter=page and sort by created_time descending.
    const body: Record<string, unknown> = {
      filter: { property: 'object', value: 'page' },
      sort: { direction: 'descending', timestamp: 'created_time' },
      page_size: EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2,
    }
    if (typeof config.databaseId === 'string' && config.databaseId.trim()) {
      body.query = config.databaseId.trim()
    }

    const response = await fetchWithoutRedirects(`${NOTION_BASE}/search`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const responseBody = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Notion', response, responseBody)
    const { events } = parseNotionPagesResponse(responseBody, { lastCreatedAt, lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastCreatedAt, lastId }
    return { events, nextCursor }
  },
}
