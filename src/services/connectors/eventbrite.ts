import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Eventbrite workflow connector — lets a FlowPilot workflow read events and
 * ticket buyers (used in #30 — Eventbrite/Luma ticket buyer to VIP nurture
 * flow).
 *
 * Auth: a Private API token (Bearer). The customer generates it in
 * Eventbrite's developer settings and stores it as the connector credential
 * (api_key auth type). API: https://www.eventbrite.com/platform/api
 *
 * Operations cover the 150-template library's needs: get_event, list_events,
 * get_attendee, list_attendees, create_event.
 */
const eventbriteConnector: ConnectorDefinition = {
  key: 'eventbrite',
  name: 'Eventbrite',
  operations: {
    get_event: {
      name: 'Get Event',
      description: 'Get a single Eventbrite event by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Eventbrite private token is required' }
        const eventId = String(input.event_id || '')
        if (!eventId) return { data: null, error: 'event_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://www.eventbriteapi.com/v3/events/${encodeURIComponent(eventId)}/`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.error_description as string || (data as Record<string, unknown>)?.error as string || `Eventbrite API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Eventbrite request failed' }
        }
      },
    },
    list_events: {
      name: 'List Events',
      description: 'List the user\'s Eventbrite events (max 100 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Eventbrite private token is required' }
        const page_size = clampPageSize(Number(input.page_size || 50), { fallback: 50, max: 100 })
        const params = new URLSearchParams({ page_size: String(page_size) })
        if (input.status) params.set('status', String(input.status))
        if (input.order_by) params.set('order_by', String(input.order_by))

        try {
          const response = await fetchWithoutRedirects(`https://www.eventbriteapi.com/v3/users/me/events/?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.error_description as string || (data as Record<string, unknown>)?.error as string || `Eventbrite API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { events: (data as Record<string, unknown>).events || [], pagination: (data as Record<string, unknown>).pagination } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Eventbrite request failed' }
        }
      },
    },
    get_attendee: {
      name: 'Get Attendee',
      description: 'Get a single Eventbrite attendee by id (within an event)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Eventbrite private token is required' }
        const eventId = String(input.event_id || '')
        if (!eventId) return { data: null, error: 'event_id is required' }
        const attendeeId = String(input.attendee_id || '')
        if (!attendeeId) return { data: null, error: 'attendee_id is required' }

        try {
          const response = await fetchWithoutRedirects(`https://www.eventbriteapi.com/v3/events/${encodeURIComponent(eventId)}/attendees/${encodeURIComponent(attendeeId)}/`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.error_description as string || (data as Record<string, unknown>)?.error as string || `Eventbrite API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Eventbrite request failed' }
        }
      },
    },
    list_attendees: {
      name: 'List Attendees',
      description: 'List attendees for an Eventbrite event (max 100 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Eventbrite private token is required' }
        const eventId = String(input.event_id || '')
        if (!eventId) return { data: null, error: 'event_id is required' }
        const page_size = clampPageSize(Number(input.page_size || 50), { fallback: 50, max: 100 })
        const params = new URLSearchParams({ page_size: String(page_size) })
        if (input.status) params.set('status', String(input.status))
        if (input.changed_since) params.set('changed_since', String(input.changed_since))

        try {
          const response = await fetchWithoutRedirects(`https://www.eventbriteapi.com/v3/events/${encodeURIComponent(eventId)}/attendees/?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.error_description as string || (data as Record<string, unknown>)?.error as string || `Eventbrite API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { attendees: (data as Record<string, unknown>).attendees || [], pagination: (data as Record<string, unknown>).pagination } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Eventbrite request failed' }
        }
      },
    },
    create_event: {
      name: 'Create Event',
      description: 'Create an Eventbrite event. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Eventbrite private token is required' }
        const name = input.name
        if (!name) return { data: null, error: 'name (the event name object) is required' }
        const start = input.start
        if (!start) return { data: null, error: 'start (the event start object with utc and timezone) is required' }
        const end = input.end
        if (!end) return { data: null, error: 'end (the event end object with utc and timezone) is required' }
        const currency = String(input.currency || 'USD')

        const body: Record<string, unknown> = {
          event: { name, start, end, currency },
        }

        try {
          const response = await fetchWithoutRedirects('https://www.eventbriteapi.com/v3/events/', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.error_description as string || (data as Record<string, unknown>)?.error as string || `Eventbrite API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Eventbrite request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://www.eventbriteapi.com/v3/users/me/', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('eventbrite', probeError)
      return false
    }
  },
}

export default eventbriteConnector
