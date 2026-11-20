import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Calendly workflow connector — lets a FlowPilot workflow read event types,
 * list and create one-off meetings, and cancel scheduled events on the
 * customer's Calendly account.
 *
 * Auth: a Personal Access Token (Bearer). The customer generates it in
 * Calendly's Integrations dashboard and stores it as the connector
 * credential (api_key auth type). API:
 * https://developer.calendly.com/api-docs/
 *
 * Operations cover the 150-template library's needs: get_user, list_event_types,
 * list_events, get_event, cancel_event, and create_one_off_invite.
 */
const calendlyConnector: ConnectorDefinition = {
  key: 'calendly',
  name: 'Calendly',
  operations: {
    get_user: {
      name: 'Get User',
      description: 'Get the Calendly user the access token belongs to (used to fetch the user URI for other calls)',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Calendly personal access token is required' }

        try {
          const response = await fetchWithoutRedirects('https://api.calendly.com/users/me', {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string || (data as Record<string, unknown>)?.title as string
            return { data: null, error: msg || `Calendly API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).resource }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Calendly request failed' }
        }
      },
    },
    list_event_types: {
      name: 'List Event Types',
      description: 'List the user\'s Calendly event types (the meeting templates a user offers)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Calendly personal access token is required' }
        const params = new URLSearchParams()
        if (input.user) params.set('user', String(input.user))
        const page_size = clampPageSize(input.page_size, { fallback: 20, max: 100 })
        params.set('per_page', String(page_size))

        try {
          const response = await fetchWithoutRedirects(`https://api.calendly.com/event_types?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string || (data as Record<string, unknown>)?.title as string
            return { data: null, error: msg || `Calendly API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { event_types: (data as Record<string, unknown>).collection || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Calendly request failed' }
        }
      },
    },
    list_events: {
      name: 'List Scheduled Events',
      description: 'List the user\'s upcoming Calendly events',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Calendly personal access token is required' }
        const params = new URLSearchParams()
        if (input.user) params.set('user', String(input.user))
        if (input.status) params.set('status', String(input.status))
        if (input.min_start_time) params.set('min_start_time', String(input.min_start_time))
        if (input.max_start_time) params.set('max_start_time', String(input.max_start_time))
        const page_size = clampPageSize(input.page_size, { fallback: 20, max: 100 })
        params.set('per_page', String(page_size))

        try {
          const response = await fetchWithoutRedirects(`https://api.calendly.com/scheduled_events?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string || (data as Record<string, unknown>)?.title as string
            return { data: null, error: msg || `Calendly API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { events: (data as Record<string, unknown>).collection || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Calendly request failed' }
        }
      },
    },
    get_event: {
      name: 'Get Scheduled Event',
      description: 'Get a single Calendly scheduled event by URI',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Calendly personal access token is required' }
        const uri = String(input.uri || input.event_uri || '')
        if (!uri) return { data: null, error: 'uri (the full event URI) is required' }

        try {
          const response = await fetchWithoutRedirects(uri, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string || (data as Record<string, unknown>)?.title as string
            return { data: null, error: msg || `Calendly API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).resource }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Calendly request failed' }
        }
      },
    },
    cancel_event: {
      name: 'Cancel Scheduled Event',
      description: 'Cancel a Calendly scheduled event. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Calendly personal access token is required' }
        const uri = String(input.uri || input.event_uri || '')
        if (!uri) return { data: null, error: 'uri (the full event URI) is required' }
        const body: Record<string, unknown> = { reason: String(input.reason || 'Cancelled by FlowPilot workflow') }

        try {
          const response = await fetchWithoutRedirects(`${uri.replace(/\/+$/, '')}/cancellation`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string || (data as Record<string, unknown>)?.title as string
            return { data: null, error: msg || `Calendly API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).resource }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Calendly request failed' }
        }
      },
    },
    create_one_off_invite: {
      name: 'Create One-Off Meeting Invite',
      description: 'Create a single-use Calendly invite for a guest. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Calendly personal access token is required' }
        const start_time = String(input.start_time || '')
        const end_time = String(input.end_time || '')
        const event_type = String(input.event_type || '')
        if (!start_time || !end_time || !event_type) return { data: null, error: 'start_time, end_time, and event_type (the event type URI) are required' }

        const body: Record<string, unknown> = {
          start_time,
          end_time,
          event_type,
        }
        if (Array.isArray(input.invitees)) body.invitees = input.invitees
        if (input.location) body.location = String(input.location)
        if (input.timezone) body.timezone = String(input.timezone)

        try {
          const response = await fetchWithoutRedirects('https://api.calendly.com/one_off_event_invites', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string || (data as Record<string, unknown>)?.title as string
            return { data: null, error: msg || `Calendly API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: (data as Record<string, unknown>).resource }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Calendly request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://api.calendly.com/users/me', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('calendly', probeError)
      return false
    }
  },
}

export default calendlyConnector
