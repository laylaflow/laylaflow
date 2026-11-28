// Monday.com "new item" event trigger provider.
//
// Monday.com's API is GraphQL. We query the most recently created items
// on a board and use the item id (numeric, sortable) as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the board's existing items.
//
// Payload: item id, name, board id, group id, group title, created_at.
// Never carries auth tokens.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const MONDAY_BASE = 'https://api.monday.com/v2'
const MAX_NAME_CHARS = 4_000

export interface MondayTriggerConfig {
  boardId: number | string
}

export interface MondayCursor {
  lastId: string
}

/** Parse a Monday GraphQL items-page response against the cursor. Exported for tests. */
export function parseMondayItemsResponse(
  body: unknown,
  cursor: MondayCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown> | null
  const boards = data && Array.isArray(data.boards) ? (data.boards as Record<string, unknown>[]) : []
  const items: Record<string, unknown>[] = []
  for (const board of boards) {
    const boardItems = board.items && Array.isArray(board.items) ? (board.items as Record<string, unknown>[]) : []
    items.push(...boardItems)
  }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; item: Record<string, unknown> }[] = []
  for (const item of items) {
    const id = typeof item.id === 'string' ? item.id : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    candidates.push({ id, numericId, item })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const item = candidate.item
    const group = item.group && typeof item.group === 'object' ? (item.group as Record<string, unknown>) : {}
    const name = typeof item.name === 'string' ? item.name : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        name: name.length > MAX_NAME_CHARS ? name.slice(0, MAX_NAME_CHARS - 1) + '…' : name,
        boardId: typeof item.board_id === 'string' || typeof item.board_id === 'number' ? String(item.board_id) : '',
        groupId: typeof group.id === 'string' ? group.id : '',
        groupTitle: typeof group.title === 'string' ? group.title : '',
        createdAt: typeof item.created_at === 'string' ? item.created_at : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const mondayEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'Monday.com credential has no API token', 401)

    const boardId = config.boardId
    if (boardId === undefined || boardId === null || boardId === '') {
      throw new EventTriggerPollError('permanent', 'Monday.com trigger needs a boardId')
    }

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    // Query the 25 most recently created items. Monday orders by id; we cap by limit and sort client-side.
    const query = `query { boards(ids: ${Number(boardId)}) { items(limit: ${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}) { id name board_id group { id title } created_at } } }`
    const response = await fetchWithoutRedirects(MONDAY_BASE, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query }),
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Monday.com', response, body, { notFoundIsPermanent: true })
    const { events } = parseMondayItemsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
