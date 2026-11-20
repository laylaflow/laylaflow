import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Mixpanel connector — uses Service Account credentials (username = service
 * account_id, password = service_account_secret) with HTTP Basic auth.
 * API: https://developer.mixpanel.com/
 */
const MIXPANEL_BASE = 'https://mixpanel.com/api/2.0'

const mixpanelConnector: ConnectorDefinition = {
  key: 'mixpanel',
  name: 'Mixpanel',
  operations: {
    list_events: {
      name: 'List Events',
      description: 'List Mixpanel events in the project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const username = String(ctx.auth.username || (ctx.auth as Record<string, unknown>).service_account_id || ctx.auth.apiKey || '')
        const secret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).service_account_secret || '')
        if (!username || !secret) return { data: null, error: 'Mixpanel service_account_id and service_account_secret are required' }
        const from = String(input.from_date || '')
        if (!from) return { data: null, error: 'from_date is required (YYYY-MM-DD)' }
        const to = String(input.to_date || from)
        try {
          const params = new URLSearchParams({ from_date: from, to_date: to })
          if (input.event && Array.isArray(input.event)) {
            for (const e of input.event) params.append('event', String(e))
          }
          const response = await fetchWithoutRedirects(`${MIXPANEL_BASE}/events/?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${username}:${secret}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Mixpanel API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { events: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Mixpanel request failed' } }
      },
    },
    list_event_properties: {
      name: 'List Event Properties',
      description: 'List the top property values for an event in Mixpanel',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const username = String(ctx.auth.username || (ctx.auth as Record<string, unknown>).service_account_id || ctx.auth.apiKey || '')
        const secret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).service_account_secret || '')
        if (!username || !secret) return { data: null, error: 'Mixpanel credentials are required' }
        const eventName = String(input.event_name || '')
        if (!eventName) return { data: null, error: 'event_name is required' }
        const propertyName = String(input.property_name || '')
        if (!propertyName) return { data: null, error: 'property_name is required' }
        try {
          const params = new URLSearchParams({ event: eventName, name: propertyName })
          const response = await fetchWithoutRedirects(`${MIXPANEL_BASE}/events/properties/top/?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${username}:${secret}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Mixpanel API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { properties: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Mixpanel request failed' } }
      },
    },
    get_funnel: {
      name: 'Get Funnel',
      description: 'Get Mixpanel funnel report',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const username = String(ctx.auth.username || (ctx.auth as Record<string, unknown>).service_account_id || ctx.auth.apiKey || '')
        const secret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).service_account_secret || '')
        if (!username || !secret) return { data: null, error: 'Mixpanel credentials are required' }
        const funnelId = String(input.funnel_id || '')
        if (!funnelId) return { data: null, error: 'funnel_id is required' }
        const from = String(input.from_date || '')
        const to = String(input.to_date || '')
        if (!from || !to) return { data: null, error: 'from_date and to_date are required (YYYY-MM-DD)' }
        try {
          const params = new URLSearchParams({ funnel_id: funnelId, from_date: from, to_date: to })
          const response = await fetchWithoutRedirects(`${MIXPANEL_BASE}/funnels/?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${username}:${secret}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Mixpanel API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { funnel: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Mixpanel request failed' } }
      },
    },
    list_people: {
      name: 'List People',
      description: 'List Mixpanel people profiles',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const username = String(ctx.auth.username || (ctx.auth as Record<string, unknown>).service_account_id || ctx.auth.apiKey || '')
        const secret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).service_account_secret || '')
        if (!username || !secret) return { data: null, error: 'Mixpanel credentials are required' }
        const limit = clampPageSize(input.limit, { fallback: 1000, max: 10000 })
        try {
          const response = await fetchWithoutRedirects(`${MIXPANEL_BASE}/engage/?limit=${limit}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${username}:${secret}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: `Mixpanel API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { people: (data as Record<string, unknown>).results || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Mixpanel request failed' } }
      },
    },
    track_event: {
      name: 'Track Event',
      description: 'Send an event to Mixpanel via the Ingest API. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const projectToken = String((ctx.auth as Record<string, unknown>).project_token || '')
        if (!projectToken) return { data: null, error: 'Mixpanel project_token is required for write operations — set it on the credential (it is separate from the service_account_id/service_account_secret pair used for reads)' }
        const event = String(input.event || '')
        if (!event) return { data: null, error: 'event is required' }
        const distinctId = String(input.distinct_id || '')
        if (!distinctId) return { data: null, error: 'distinct_id is required' }
        const body = [{ event, properties: { distinct_id: distinctId, token: projectToken, ...(input.properties && typeof input.properties === 'object' ? input.properties as Record<string, unknown> : {}) } }]
        try {
          const response = await fetchWithoutRedirects('https://api.mixpanel.com/track', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: new URLSearchParams({ data: JSON.stringify(body) }).toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          if (!response.ok) return { data: null, error: `Mixpanel track API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          const text = await response.text()
          return { data: { result: text === '1' } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Mixpanel track request failed' } }
      },
    },
    set_user_profile: {
      name: 'Set User Profile',
      description: 'Update a Mixpanel user profile via Engage API. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const username = String(ctx.auth.username || (ctx.auth as Record<string, unknown>).service_account_id || ctx.auth.apiKey || '')
        const secret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).service_account_secret || '')
        if (!username || !secret) return { data: null, error: 'Mixpanel credentials are required' }
        const distinctId = String(input.distinct_id || '')
        if (!distinctId) return { data: null, error: 'distinct_id is required' }
        const projectToken = String((ctx.auth as Record<string, unknown>).project_token || '')
        if (!projectToken) return { data: null, error: 'Mixpanel project_token is required for write operations — set it on the credential (it is separate from the service_account_id/service_account_secret pair used for reads)' }
        const properties = input.properties
        if (!properties || typeof properties !== 'object') return { data: null, error: 'properties (object) is required' }
        const body = [{ $token: projectToken, $distinct_id: distinctId, $set: properties }]
        try {
          const response = await fetchWithoutRedirects('https://api.mixpanel.com/engage', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: new URLSearchParams({ data: JSON.stringify(body) }).toString(),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          if (!response.ok) return { data: null, error: `Mixpanel engage API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data: { ok: true } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Mixpanel engage request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const username = String(ctx.auth.username || (ctx.auth as Record<string, unknown>).service_account_id || ctx.auth.apiKey || '')
    const secret = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).service_account_secret || '')
    if (!username || !secret) return false
    try {
      const today = new Date().toISOString().slice(0, 10)
      const response = await fetchWithoutRedirects(`${MIXPANEL_BASE}/events/?from_date=${today}&to_date=${today}`, {
        headers: { Authorization: 'Basic ' + Buffer.from(`${username}:${secret}`).toString('base64'), Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('mixpanel', probeError); return false }
  },
}

export default mixpanelConnector
