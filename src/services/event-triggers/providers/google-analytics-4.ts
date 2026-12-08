// Google Analytics 4 "report row" event trigger provider.
//
// GA4 doesn't have a "new row" webhook. Instead, this provider polls
// runReport against a fixed dimension+metric pair and uses the row's
// dimension values as the cursor (GA4 row ids are dimension-value tuples).
//
// The provider is meant for "fire on a new report row appearing" — e.g.,
// fire on a new page-path appearing in the top-pages report, or a new
// device-type appearing in the device breakdown.
//
// Baseline (cursor null): cursor at "now", nothing fires, no API call — a
// new trigger never replays the report's existing rows.
//
// Payload: row id (concatenation of dimension values), dimension values
// (named), metric values (named). Never carries the GA4 access token.

import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const GA4_BASE = 'https://analyticsdata.googleapis.com/v1beta'

export interface GA4TriggerConfig {
  propertyId: string
  /** Required: dimensions array (e.g. [{name: "pagePath"}]). */
  dimensions: Array<{ name: string }>
  /** Required: metrics array (e.g. [{name: "sessions"}]). */
  metrics: Array<{ name: string }>
  /** Optional: start date (default 30daysAgo). */
  startDate?: string
  /** Optional: end date (default today). */
  endDate?: string
  /** Optional: limit on the number of rows returned (default 100). */
  limit?: number
}

export interface GA4Cursor {
  lastRowId: string
}

function extractRowId(dimensionValues: Record<string, unknown>[]): string {
  // Concatenate the dimension values as a stable row id.
  return dimensionValues
    .map(dv => String((dv as Record<string, unknown>).value || ''))
    .join('|')
}

/** Parse a GA4 runReport response against the cursor. Exported for tests. */
export function parseGA4ReportResponse(
  body: unknown,
  cursor: GA4Cursor,
  dimensionNames: Array<{ name: string }>,
  metricNames: Array<{ name: string }>,
): { events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] } {
  const rows = (body && typeof body === 'object' ? (body as Record<string, unknown>).rows : null) as Record<string, unknown>[] | null
  if (!Array.isArray(rows)) return { events: [] }
  const seen = new Set<string>([cursor.lastRowId])
  const candidates: { id: string; row: Record<string, unknown> }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const dimensionValues = Array.isArray(row.dimensionValues) ? (row.dimensionValues as Record<string, unknown>[]) : []
    const id = extractRowId(dimensionValues)
    if (!id || seen.has(id)) continue
    if (cursor.lastRowId && id === cursor.lastRowId) continue
    candidates.push({ id, row })
  }
  // GA4 returns rows in the order of dimensions; reverse to oldest-first is not strictly necessary but we keep it consistent.
  candidates.reverse()
  const batch = candidates.slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)
  const events: { id: string; payload: Record<string, unknown>; cursor: unknown }[] = []
  for (const candidate of batch) {
    const row = candidate.row
    const dimensionValues = Array.isArray(row.dimensionValues) ? (row.dimensionValues as Record<string, unknown>[]) : []
    const metricValues = Array.isArray(row.metricValues) ? (row.metricValues as Record<string, unknown>[]) : []
    const dimensions: Record<string, string> = {}
    dimensionNames.forEach((dim, i) => {
      dimensions[dim.name] = i < dimensionValues.length ? String(dimensionValues[i].value ?? '') : ''
    })
    const metrics: Record<string, string> = {}
    metricNames.forEach((metric, i) => {
      metrics[metric.name] = i < metricValues.length ? String(metricValues[i].value ?? '') : ''
    })
    events.push({
      id: candidate.id,
      payload: {
        rowId: candidate.id,
        dimensions,
        metrics,
      },
      cursor: { lastRowId: candidate.id },
    })
  }
  return { events }
}

export const ga4EventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const token = String(ctx.auth.accessToken || '')
    if (!token) throw new EventTriggerPollError('auth', 'Google OAuth access token is required', 401)
    const propertyId = typeof config.propertyId === 'string' ? config.propertyId.trim() : ''
    if (!propertyId) throw new EventTriggerPollError('permanent', 'GA4 trigger needs a propertyId')
    const dimensions = config.dimensions
    if (!Array.isArray(dimensions) || dimensions.length === 0) throw new EventTriggerPollError('permanent', 'GA4 trigger needs a dimensions array')
    const metrics = config.metrics
    if (!Array.isArray(metrics) || metrics.length === 0) throw new EventTriggerPollError('permanent', 'GA4 trigger needs a metrics array')

    // Baseline: cursor at "now", nothing fires, nothing is fetched.
    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastRowId: '' } }
    }

    const parsed = typeof cursor === 'object' && cursor !== null ? (cursor as { lastRowId?: unknown }) : {}
    const lastRowId = typeof parsed.lastRowId === 'string' ? parsed.lastRowId : ''

    const limit = Math.min(Math.max(Math.trunc(Number(config.limit || 100)), 1), 10000)
    const body: Record<string, unknown> = {
      dimensions,
      metrics,
      dateRanges: [{ startDate: String(config.startDate || '30daysAgo'), endDate: String(config.endDate || 'today') }],
      limit,
    }
    const response = await fetchWithoutRedirects(`${GA4_BASE}/properties/${encodeURIComponent(propertyId)}:runReport`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: ctx.signal ?? AbortSignal.timeout(20_000),
    })
    const responseBody = await readBoundedJson<unknown>(response)
    throwForProviderStatus('GA4', response, responseBody)
    const { events } = parseGA4ReportResponse(responseBody, { lastRowId }, dimensions, metrics)
    const nextCursor = events.length > 0 ? events[events.length - 1].cursor : { lastRowId }
    return { events, nextCursor }
  },
}
