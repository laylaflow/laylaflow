// Box "new file in folder" event trigger provider.
//
// GET /2.0/folders/{folderId}/items?limit=100&fields=name,size,modified_at
// returns items in a Box folder. We use the file id (numeric, sortable) as
// the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the folder's existing files.
//
// Payload: file id, name, size, modified_at, type ('file'). Never carries
// the Box OAuth access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const BOX_BASE = 'https://api.box.com/2.0'
const MAX_NAME_CHARS = 4_000

export interface BoxTriggerConfig {
  folderId: string
}

export interface BoxCursor {
  lastId: string
}

/** Parse a Box folder items response against the cursor. Exported for tests. */
export function parseBoxFilesResponse(
  body: unknown,
  cursor: BoxCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const entries = (body && typeof body === 'object' ? (body as Record<string, unknown>).entries : null) as Record<string, unknown>[] | null
  if (!Array.isArray(entries)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; file: Record<string, unknown> }[] = []
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') continue
    const file = raw as Record<string, unknown>
    // Only 'file' type entries fire; skip folders and web links.
    if (file.type !== 'file') continue
    const id = typeof file.id === 'string' ? file.id : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    candidates.push({ id, numericId, file })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const file = candidate.file
    const name = typeof file.name === 'string' ? file.name : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        name: name.length > MAX_NAME_CHARS ? name.slice(0, MAX_NAME_CHARS - 1) + '…' : name,
        size: typeof file.size === 'number' ? file.size : null,
        modifiedAt: typeof file.modified_at === 'string' ? file.modified_at : '',
        etag: typeof file.etag === 'string' ? file.etag : '',
        type: 'file',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const boxEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Box credential has no OAuth access token', 401)

    const folderId = typeof config.folderId === 'string' ? config.folderId.trim() : '0'
    if (!folderId) throw new EventTriggerPollError('permanent', 'Box trigger needs a folderId (or "0" for root)')

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const response = await fetchWithoutRedirects(`${BOX_BASE}/folders/${encodeURIComponent(folderId)}/items?limit=${EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2}&fields=name,size,modified_at,etag,type`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Box', response, body, { notFoundIsPermanent: true })
    const { events } = parseBoxFilesResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
