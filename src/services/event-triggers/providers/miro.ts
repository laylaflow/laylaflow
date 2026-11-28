// Miro "new board" event trigger provider.
//
// GET /v2/boards?limit=N&offset=0 returns boards newest-first (Miro's
// default sort is by createdAt desc). We use the board id (uuid, sortable
// lexicographically) as the cursor — Miro ids are uuids that are NOT
// guaranteed to sort by creation time, so we rely on the API's returned
// order (newest-first) and reverse to oldest-first.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays existing boards.
//
// Payload: board id, name, description, createdAt, modifiedAt, owner.
// Never carries the Miro OAuth access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const MIRO_BASE = 'https://api.miro.com/v2'

export interface MiroCursor {
  lastId: string
}

/** Parse a Miro boards-list response against the cursor. Exported for tests. */
export function parseMiroBoardsResponse(
  body: unknown,
  cursor: MiroCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; board: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const board = raw as Record<string, unknown>
    const id = typeof board.id === 'string' ? board.id : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    candidates.push({ id, board })
  }
  // Miro returns newest-first; reverse to oldest-first.
  candidates.reverse()
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const board = candidate.board
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        name: typeof board.name === 'string' ? board.name : '',
        description: typeof board.description === 'string' ? board.description : '',
        viewLink: typeof board.viewLink === 'string' ? board.viewLink : '',
        sharingPolicy: board.sharingPolicy && typeof board.sharingPolicy === 'object' ? board.sharingPolicy : {},
        permissionPolicy: board.permissionPolicy && typeof board.permissionPolicy === 'object' ? board.permissionPolicy : {},
        createdAt: typeof board.createdAt === 'string' ? board.createdAt : '',
        modifiedAt: typeof board.modifiedAt === 'string' ? board.modifiedAt : '',
        createdBy: typeof board.createdBy === 'string' ? board.createdBy : '',
        ownerId: typeof board.owner && typeof board.owner === 'object' && typeof (board.owner as Record<string, unknown>).id === 'string'
          ? (board.owner as Record<string, unknown>).id as string
          : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const miroEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Miro credential has no OAuth access token', 401)

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const limit = Math.min(Math.max(Math.trunc(Number((_config as { limit?: unknown }).limit) || 50), 1), 50)
    const response = await fetchWithoutRedirects(`${MIRO_BASE}/boards?limit=${limit}&offset=0`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Miro', response, body)
    const { events } = parseMiroBoardsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
