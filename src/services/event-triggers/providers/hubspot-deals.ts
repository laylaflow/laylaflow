// HubSpot "new deal" event trigger provider.
//
// GET /crm/v3/objects/deals returns deals newest-first. We use the deal id
// (numeric, sortable) as the cursor.
//
// Baseline (cursor null): read one bounded page, save its newest record ID,
// and emit nothing. The next poll therefore sees only records after creation.
//
// Payload: deal id, dealName, amount, dealStage, createdDate, closedDate.
// Never carries the HubSpot access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus, getBaselineCursorId } from './shared'

const HUBSPOT_BASE = 'https://api.hubapi.com'
const MAX_STRING_CHARS = 4_000

export interface HubspotDealsCursor {
  lastId: string
}

/** Parse a HubSpot deals-list response against the cursor. Exported for tests. */
export function parseHubspotDealsResponse(
  body: unknown,
  cursor: HubspotDealsCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const data = (body && typeof body === 'object' ? (body as Record<string, unknown>).results : null) as Record<string, unknown>[] | null
  if (!Array.isArray(data)) return { events: [] }
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; deal: Record<string, unknown> }[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const deal = raw as Record<string, unknown>
    const id = typeof deal.id === 'string'
      ? deal.id
      : (typeof deal.id === 'number' ? String(deal.id) : '')
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    candidates.push({ id, numericId, deal })
  }
  // Oldest first — HubSpot deal ids are monotonic numerics.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const deal = candidate.deal
    const properties = deal.properties && typeof deal.properties === 'object' ? (deal.properties as Record<string, unknown>) : {}
    const truncate = (value: unknown): string => {
      if (typeof value !== 'string') return ''
      return value.length > MAX_STRING_CHARS ? value.slice(0, MAX_STRING_CHARS - 1) + '…' : value
    }
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        dealName: truncate(properties.dealname ?? properties.dealName),
        amount: typeof properties.amount === 'string' ? properties.amount : (typeof properties.amount === 'number' ? properties.amount : null),
        dealStage: typeof properties.dealstage === 'string' ? properties.dealstage : (typeof properties.dealStage === 'string' ? properties.dealStage : ''),
        createdDate: typeof properties.createdate === 'string' ? properties.createdate : (typeof properties.createdate === 'number' ? String(properties.createdate) : ''),
        closedDate: typeof properties.closedate === 'string' ? properties.closedate : (typeof properties.closedate === 'number' ? String(properties.closedate) : ''),
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const hubspotDealsEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, _config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || ctx.auth.apiKey || '')
    if (!token) throw new EventTriggerPollError('auth', 'HubSpot credential has no access token', 401)

    const baseline = cursor === null || cursor === undefined
    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const params = new URLSearchParams({
      limit: String(EVENT_TRIGGER_MAX_EVENTS_PER_POLL * 2),
      properties: 'dealname,amount,dealstage,createdate,closedate',
      sort: '-hs_lastmodifieddate',
    })
    const response = await fetchWithoutRedirects(`${HUBSPOT_BASE}/crm/v3/objects/deals?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('HubSpot', response, body, { notFoundIsPermanent: true })
    if (baseline) {
      return { events: [], nextCursor: { lastId: getBaselineCursorId(body, ['results'], 'id', true) } }
    }
    const { events } = parseHubspotDealsResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
