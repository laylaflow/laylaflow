// Trello "new card" event trigger provider.
//
// GET /1/lists/{listId}/cards returns the cards on a Trello list. We use
// the card id (short string, sortable lexicographically because Trello ids
// start with a fixed-length prefix) as the cursor.
//
// Actually, Trello card ids are 24-character hex strings that sort
// lexicographically by creation order. The id is unique per card.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the list's existing cards.
//
// Payload: card id, name, short url, list id, due date, labels, closed.
// Never carries the Trello API key or token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const TRELLO_BASE = 'https://api.trello.com/1'
const MAX_NAME_CHARS = 4_000

export interface TrelloTriggerConfig {
  listId: string
}

export interface TrelloCursor {
  lastId: string
}

/** Parse a Trello cards-list response against the cursor. Exported for tests. */
export function parseTrelloCardsResponse(
  body: unknown,
  cursor: TrelloCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; card: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const card = raw as Record<string, unknown>
    const id = typeof card.id === 'string' ? card.id : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id <= cursor.lastId) continue
    candidates.push({ id, card })
  }
  // Oldest first.
  candidates.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const card = candidate.card
    const name = typeof card.name === 'string' ? card.name : ''
    const labels = Array.isArray(card.labels) ? (card.labels as Record<string, unknown>[]).map(l => ({
      id: typeof l.id === 'string' ? l.id : '',
      name: typeof l.name === 'string' ? l.name : '',
      color: typeof l.color === 'string' ? l.color : '',
    })) : []
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        name: name.length > MAX_NAME_CHARS ? name.slice(0, MAX_NAME_CHARS - 1) + '…' : name,
        shortUrl: typeof card.shortUrl === 'string' ? card.shortUrl : '',
        url: typeof card.url === 'string' ? card.url : '',
        listId: typeof card.idList === 'string' ? card.idList : '',
        boardId: typeof card.idBoard === 'string' ? card.idBoard : '',
        due: typeof card.due === 'string' ? card.due : '',
        closed: Boolean(card.closed),
        labels,
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const trelloEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || (ctx.auth as Record<string, unknown>).key || '')
    const token = String(ctx.auth.accessToken || (ctx.auth as Record<string, unknown>).token || ctx.auth.password || '')
    if (!apiKey || !token) throw new EventTriggerPollError('auth', 'Trello credential needs an API key and a token', 401)

    const listId = typeof config.listId === 'string' ? config.listId.trim() : ''
    if (!listId) throw new EventTriggerPollError('permanent', 'Trello trigger needs a listId')

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const params = new URLSearchParams({
      key: apiKey,
      token,
      fields: 'name,shortUrl,url,idList,idBoard,due,closed,labels',
    })
    const response = await fetchWithoutRedirects(`${TRELLO_BASE}/lists/${encodeURIComponent(listId)}/cards?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Trello', response, body, { notFoundIsPermanent: true })
    const { events } = parseTrelloCardsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
