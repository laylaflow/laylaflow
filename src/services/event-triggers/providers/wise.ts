// Wise "new transfer" event trigger provider.
//
// GET /v1/transfers?profileId={profileId}&limit=N&offset=0 returns
// transfers newest-first (Wise's default). We use the transfer id
// (numeric, sortable) as the cursor.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the profile's existing transfers.
//
// Payload: transfer id, recipient name, status, source currency, source
// amount, target currency, target amount, created at, reference.
// Never carries the Wise API token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const WISE_BASE = 'https://api.wise.com'

function wiseAuth(ctx: { auth: Record<string, unknown> }): string {
  const token = String(ctx.auth.apiKey || ctx.auth.username || '')
  return 'Basic ' + Buffer.from(`${token}:`).toString('base64')
}

function wiseProfileId(ctx: { auth: Record<string, unknown> }, config?: Record<string, unknown>): string {
  return String((config && config.profile_id) || (ctx.auth as Record<string, unknown>).profile_id || (ctx.auth as Record<string, unknown>).profileId || '')
}

export interface WiseCursor {
  lastId: string
}

/** Parse a Wise transfers-list response against the cursor. Exported for tests. */
export function parseWiseTransfersResponse(
  body: unknown,
  cursor: WiseCursor,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : []
  const seen = new Set<string>([cursor.lastId])
  const candidates: { id: string; numericId: number; transfer: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const transfer = raw as Record<string, unknown>
    const id = typeof transfer.id === 'number' ? String(transfer.id) : ''
    if (!id || seen.has(id)) continue
    if (cursor.lastId && id === cursor.lastId) continue
    const numericId = Number(id)
    if (!Number.isFinite(numericId)) continue
    candidates.push({ id, numericId, transfer })
  }
  // Oldest first.
  candidates.sort((a, b) => a.numericId - b.numericId)
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const transfer = candidate.transfer
    const sourceCurrency = typeof transfer.sourceCurrency === 'string' ? transfer.sourceCurrency : ''
    const targetCurrency = typeof transfer.targetCurrency === 'string' ? transfer.targetCurrency : ''
    const recipient = transfer.recipient && typeof transfer.recipient === 'object' ? (transfer.recipient as Record<string, unknown>) : {}
    events.push({
      id: candidate.id,
      payload: {
        id: candidate.id,
        status: typeof transfer.status === 'string' ? transfer.status : '',
        reference: typeof transfer.reference === 'string' ? transfer.reference : '',
        recipientId: typeof transfer.recipient === 'number' ? transfer.recipient : null,
        recipientName: typeof recipient.name === 'string' ? recipient.name : '',
        sourceCurrency,
        sourceValue: typeof transfer.sourceValue === 'number' ? transfer.sourceValue : null,
        targetCurrency,
        targetValue: typeof transfer.targetValue === 'number' ? transfer.targetValue : null,
        createdAt: typeof transfer.created === 'string' ? transfer.created : '',
      },
      cursor: { lastId: candidate.id },
    })
  }
  return { events }
}

export const wiseEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.apiKey || ctx.auth.username || '')
    if (!token) throw new EventTriggerPollError('auth', 'Wise credential has no API token', 401)
    const profileId = wiseProfileId(ctx, config)
    if (!profileId) throw new EventTriggerPollError('permanent', 'Wise trigger needs a profile_id on the credential or in the trigger config')

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastId?: unknown }) : {}
    const lastId = typeof parsed.lastId === 'string' ? parsed.lastId : ''

    const limit = Math.min(Math.max(Math.trunc(Number(config.limit || 50)), 1), 100)
    const response = await fetchWithoutRedirects(`${WISE_BASE}/v1/transfers?profileId=${encodeURIComponent(profileId)}&limit=${limit}&offset=0`, {
      method: 'GET',
      headers: { Authorization: wiseAuth(ctx), Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const body = await readBoundedJson<unknown>(response)
    throwForProviderStatus('Wise', response, body, { notFoundIsPermanent: true })
    const { events } = parseWiseTransfersResponse(body, { lastId })
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastId }
    return { events, nextCursor }
  },
}
