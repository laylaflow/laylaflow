import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Luma workflow connector — lets a LaylaFlow workflow read events and guests
 * (used in #30 — Eventbrite/Luma ticket buyer to VIP nurture flow).
 *
 * Auth: an API key (Bearer, header `x-luma-api-key`). The customer generates
 * it in Luma's developer settings and stores it as the connector credential
 * (api_key auth type). API: https://docs.lu.ma/
 *
 * Operations cover the 150-template library's needs: get_event, list_events,
 * list_guests, get_guest.
 */
const lumaConnector: ConnectorDefinition = {
  key: 'luma',
  name: 'Luma',
  operations: {
    get_event: {
      name: 'Get Event',
      description: 'Get a single Luma event by api_id or slug',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Luma API key is required' }
        const eventId = String(input.event_id || '')
        if (!eventId) return { data: null, error: 'event_id (the Luma event api_id or slug) is required' }

        try {
          const response = await fetchWithoutRedirects(`https://api.lu.ma/public/v1/event/get?api_id=${encodeURIComponent(eventId)}`, {
            method: 'GET',
            headers: { 'x-luma-api-key': token, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || (data as Record<string, unknown>)?.error as string || `Luma API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Luma request failed' }
        }
      },
    },
    list_events: {
      name: 'List Events',
      description: 'List the user\'s Luma events (max 100 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Luma API key is required' }
        const limit = clampPageSize(input.limit, { fallback: 50, max: 100 })
        const params = new URLSearchParams({ limit: String(limit), pagination: 'true' })
        if (input.after) params.set('after', String(input.after))

        try {
          const response = await fetchWithoutRedirects(`https://api.lu.ma/public/v1/event/list?${params.toString()}`, {
            method: 'GET',
            headers: { 'x-luma-api-key': token, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || (data as Record<string, unknown>)?.error as string || `Luma API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { events: (data as Record<string, unknown>).events || [], has_more: (data as Record<string, unknown>).has_more } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Luma request failed' }
        }
      },
    },
    list_guests: {
      name: 'List Guests',
      description: 'List guests for a Luma event (max 100 per page)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Luma API key is required' }
        const eventId = String(input.event_id || '')
        if (!eventId) return { data: null, error: 'event_id is required' }
        const limit = clampPageSize(input.limit, { fallback: 50, max: 100 })
        const params = new URLSearchParams({ event_api_id: String(eventId), limit: String(limit), pagination: 'true' })
        if (input.after) params.set('after', String(input.after))
        if (input.status) params.set('status', String(input.status))

        try {
          const response = await fetchWithoutRedirects(`https://api.lu.ma/public/v1/event/get-guests?${params.toString()}`, {
            method: 'GET',
            headers: { 'x-luma-api-key': token, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || (data as Record<string, unknown>)?.error as string || `Luma API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { guests: (data as Record<string, unknown>).guests || [], has_more: (data as Record<string, unknown>).has_more } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Luma request failed' }
        }
      },
    },
    get_guest: {
      name: 'Get Guest',
      description: 'Get a single Luma guest by guest_api_id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = String(ctx.auth.apiKey || '')
        if (!token) return { data: null, error: 'Luma API key is required' }
        const guestId = String(input.guest_id || '')
        if (!guestId) return { data: null, error: 'guest_id (the guest_api_id) is required' }

        try {
          const response = await fetchWithoutRedirects(`https://api.lu.ma/public/v1/event/get-guests?event_api_id=&guest_api_id=${encodeURIComponent(guestId)}`, {
            method: 'GET',
            headers: { 'x-luma-api-key': token, Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data: null, error: (data as Record<string, unknown>)?.message as string || (data as Record<string, unknown>)?.error as string || `Luma API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const guests = (data as Record<string, unknown>).guests
          return { data: Array.isArray(guests) && guests.length > 0 ? guests[0] : null }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Luma request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = String(ctx.auth.apiKey || '')
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://api.lu.ma/public/v1/event/list?limit=1', {
        headers: { 'x-luma-api-key': token, Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('luma', probeError)
      return false
    }
  },
}

export default lumaConnector
