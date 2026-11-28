// Pipedrive "new deal" event trigger provider.
//
// GET /v1/deals?limit=100&start=0 returns deals newest-first (Pipedrive's
// default sort is by add_time desc). We use the deal id (numeric, sortable)
// as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the pipeline's existing deals.
//
// Payload: deal id, title, value, currency, status, person id, org id,
// stage id, add_time. Never carries the API token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const PIPEDRIVE_BASE = 'https://api.pipedrive.com/v1'
const SCAN_PAGE_SIZE = 100
const MAX_PAGES = 3
const MAX_TITLE_CHARS = 4_000

export interface PipedriveCursor {
  lastId: string
}

/** Parse a deals-list response against the cursor. Exported for tests. */
export function parsePipedriveDealsResponse(
  body: unknown,
  cursor: PipedriveCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).data : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; deal: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const deal = raw as Record<string, unknown>
    const id = typeof deal.id === 'number' ? String(deal.id) : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    candidates.push({ id, numericId, deal })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const deal = candidate.deal
    const title = typeof deal.title === 'string' ? deal.title : ''
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        title: title.length > MAX_TITLE_CHARS ? title.slice(0, MAX_TITLE_CHARS - 1) + '…' : title,
        value: typeof deal.value === 'number' ? deal.value : null,
        currency: typeof deal.currency === 'string' ? deal.currency : '',
        status: typeof deal.status === 'string' ? deal.status : '',
        personId: typeof deal.person_id === 'number' ? deal.person_id : null,
        orgId: typeof deal.org_id === 'number' ? deal.org_id : null,
        stageId: typeof deal.stage_id === 'number' ? deal.stage_id : null,
        addTime: typeof deal.add_time === 'string' ? deal.add_time : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const pipedriveEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const apiKey = String(ctx.auth.apiKey || '')
    if (!apiKey) throw new EventTriggerPollError('auth', 'Pipedrive credential has no API token', 401)

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const rows: Record<string, unknown>[] = []
    for (let page = 0; page < MAX_PAGES; page++) {
      const start = page * SCAN_PAGE_SIZE
      const response = await fetchWithoutRedirects(`${PIPEDRIVE_BASE}/deals?api_token=${encodeURIComponent(apiKey)}&limit=${SCAN_PAGE_SIZE}&start=${start}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      })
      const body = await readBoundedJson<unknown>(response)
      throwForProviderStatus('Pipedrive', response, body)
      const pageRows = Array.isArray((body as Record<string, unknown>)?.data) ? ((body as Record<string, unknown>).data as Record<string, unknown>[]) : []
      rows.push(...pageRows)
      if (pageRows.length === 0 || pageRows.length < SCAN_PAGE_SIZE) break
      if (parsePipedriveDealsResponse({ data: rows }, { lastId }).events.length >= EVENT_TRIGGER_MAX_EVENTS_PER_POLL) break
    }
    const { events } = parsePipedriveDealsResponse({ data: rows }, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
