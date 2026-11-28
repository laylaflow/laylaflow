// Facebook Lead Ads "new lead" polling trigger.
//
// The provider polls one explicitly selected lead form. It establishes a
// no-replay baseline on first activation, then emits stable lead IDs in
// chronological order. Access tokens are used only for transport and are
// never copied into event payloads or cursors.

import { isMetaTokenRevoked, META_RECONNECT_MESSAGE } from '@/services/meta-oauth'
import { fetchWithoutRedirects } from '@/services/connectors/http-client'
import { readBoundedJson } from '@/services/http-utils'
import { EventTriggerPollError, type EventTriggerPollResult, type EventTriggerProvider } from '../types'
import { EVENT_TRIGGER_MAX_EVENTS_PER_POLL } from '../helpers'
import { throwForProviderStatus } from './shared'

const GRAPH = 'https://graph.facebook.com/v21.0'
const PAGE_SIZE = 100

export interface FacebookLeadCursor {
  lastTimestamp: string
  seenAtLast: string[]
}

export interface FacebookLead {
  id: string
  created_time: string
  field_data: unknown[]
}

export function selectNewFacebookLeads(
  leads: FacebookLead[],
  cursor: FacebookLeadCursor,
): { events: Array<{ id: string; payload: Record<string, unknown>; cursor: FacebookLeadCursor }> } {
  const lastMs = Date.parse(cursor.lastTimestamp)
  const seenAtLast = new Set(cursor.seenAtLast)
  const unique = new Map<string, FacebookLead>()
  for (const lead of leads) {
    const timestamp = Date.parse(lead.created_time)
    if (!lead.id || !Number.isFinite(timestamp)) continue
    if (Number.isFinite(lastMs) && (timestamp < lastMs || (timestamp === lastMs && seenAtLast.has(lead.id)))) continue
    unique.set(lead.id, lead)
  }

  const ordered = [...unique.values()]
    .sort((a, b) => Date.parse(a.created_time) - Date.parse(b.created_time) || a.id.localeCompare(b.id))
    .slice(0, EVENT_TRIGGER_MAX_EVENTS_PER_POLL)

  let position: FacebookLeadCursor = { lastTimestamp: cursor.lastTimestamp, seenAtLast: [...cursor.seenAtLast] }
  const events = ordered.map(lead => {
    position = Date.parse(lead.created_time) === Date.parse(position.lastTimestamp)
      ? { lastTimestamp: position.lastTimestamp, seenAtLast: [...position.seenAtLast, lead.id].slice(-500) }
      : { lastTimestamp: lead.created_time, seenAtLast: [lead.id] }
    return {
      id: lead.id,
      payload: { id: lead.id, created_time: lead.created_time, field_data: lead.field_data, form_id: '' },
      cursor: position,
    }
  })
  return { events }
}

function readCursor(value: unknown): FacebookLeadCursor {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  const lastTimestamp = typeof raw.lastTimestamp === 'string' && Number.isFinite(Date.parse(raw.lastTimestamp))
    ? raw.lastTimestamp
    : new Date(0).toISOString()
  const seenAtLast = Array.isArray(raw.seenAtLast)
    ? raw.seenAtLast.filter((id): id is string => typeof id === 'string' && id.length <= 256).slice(-500)
    : []
  return { lastTimestamp, seenAtLast }
}

export const facebookLeadAdsEventTriggerProvider: EventTriggerProvider = {
  async poll(ctx, config, cursor): Promise<EventTriggerPollResult> {
    const auth = ctx.auth as Record<string, unknown>
    const token = String(auth.accessToken || auth.access_token || auth.apiKey || auth.token || '')
    const formId = typeof config.formId === 'string' ? config.formId.trim() : ''
    if (!token) throw new EventTriggerPollError('auth', 'Facebook Lead Ads credential has no access token', 401)
    if (!/^\d{5,30}$/.test(formId)) throw new EventTriggerPollError('permanent', 'Facebook Lead Ads trigger needs a valid numeric lead form ID', 400)

    if (cursor === null || cursor === undefined) {
      return { events: [], nextCursor: { lastTimestamp: new Date().toISOString(), seenAtLast: [] } satisfies FacebookLeadCursor }
    }

    const current = readCursor(cursor)
    const since = Math.max(0, Math.floor(Date.parse(current.lastTimestamp) / 1000) - 1)
    const params = new URLSearchParams({
      fields: 'id,created_time,field_data',
      limit: String(PAGE_SIZE),
      since: String(since),
      access_token: token,
    })
    const response = await fetchWithoutRedirects(`${GRAPH}/${encodeURIComponent(formId)}/leads?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: ctx.signal ?? AbortSignal.timeout(20000),
    })
    const body = await readBoundedJson<Record<string, unknown>>(response)
    const providerError = body.error && typeof body.error === 'object' ? body.error as Record<string, unknown> : null
    if (!response.ok && isMetaTokenRevoked(response.status, providerError?.message, providerError?.code)) {
      throw new EventTriggerPollError('auth', META_RECONNECT_MESSAGE, response.status)
    }
    throwForProviderStatus('Facebook Lead Ads', response, body)

    const rows = Array.isArray(body.data) ? body.data as Record<string, unknown>[] : []
    const leads: FacebookLead[] = rows.map(row => ({
      id: typeof row.id === 'string' ? row.id : '',
      created_time: typeof row.created_time === 'string' ? row.created_time : '',
      field_data: Array.isArray(row.field_data) ? row.field_data : [],
    }))
    const { events } = selectNewFacebookLeads(leads, current)
    const formEvents = events.map(event => ({
      ...event,
      payload: { ...event.payload, form_id: formId },
    }))
    return {
      events: formEvents,
      nextCursor: formEvents.length > 0 ? formEvents[formEvents.length - 1].cursor : current,
    }
  },
}
