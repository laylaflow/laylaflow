import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Amplitude connector — uses an API key + secret key (HTTP Basic auth).
 * For the HTTP API (export), uses an API key + Secret Key in Basic auth.
 * For the Ingest API (track_event / identify), uses the project's API key
 * in the body.
 * API: https://www.docs.developers.amplitude.com/
 */
const AMPLITUDE_BASE = 'https://amplitude.com/api/2'

const amplitudeConnector: ConnectorDefinition = {
  key: 'amplitude',
  name: 'Amplitude',
  operations: {
    list_events: {
      name: 'List Events (export)',
      description: 'List events in a date range (HTTP export API)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        const secretKey = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).secret_key || '')
        if (!apiKey || !secretKey) return { data: null, error: 'Amplitude API key and secret key are required' }
        const startDate = String(input.start_date || '')
        if (!startDate) return { data: null, error: 'start_date is required (YYYY-MM-DD or RFC3339)' }
        const endDate = String(input.end_date || '')
        if (!endDate) return { data: null, error: 'end_date is required (YYYY-MM-DD or RFC3339)' }
        const params = new URLSearchParams({ start: startDate, end: endDate })
        if (typeof input.event_type === 'string' && input.event_type.trim()) params.set('event_type', input.event_type.trim())
        try {
          const response = await fetchWithoutRedirects(`${AMPLITUDE_BASE}/export?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:${secretKey}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          if (!response.ok) {
            const text = await response.text()
            return { data: null, error: text.slice(0, 500) || `Amplitude API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          // Amplitude's export returns newline-delimited JSON; return the raw text.
          const text = await response.text()
          return { data: { raw: text, contentType: 'application/x-ndjson', size: text.length } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Amplitude request failed' } }
      },
    },
    get_event_segmentation: {
      name: 'Get Event Segmentation',
      description: 'Run an event segmentation report',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        const secretKey = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).secret_key || '')
        if (!apiKey || !secretKey) return { data: null, error: 'Amplitude API key and secret key are required' }
        const eventType = String(input.event_type || '')
        if (!eventType) return { data: null, error: 'event_type is required' }
        const startDate = String(input.start_date || '')
        if (!startDate) return { data: null, error: 'start_date is required (YYYYMMDD)' }
        const endDate = String(input.end_date || '')
        if (!endDate) return { data: null, error: 'end_date is required (YYYYMMDD)' }
        const params = new URLSearchParams({ e: JSON.stringify({ event_type: eventType }), start: startDate, end: endDate })
        try {
          const response = await fetchWithoutRedirects(`${AMPLITUDE_BASE}/events/segmentation?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:${secretKey}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const text = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Amplitude API error ${response.status}`
            return { data, error: text, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { report: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Amplitude request failed' } }
      },
    },
    track_event: {
      name: 'Track Event',
      description: 'Track an event via Amplitude HTTP API. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        if (!apiKey) return { data: null, error: 'Amplitude API key is required' }
        const userId = String(input.user_id || input.device_id || '')
        if (!userId) return { data: null, error: 'user_id or device_id is required' }
        const eventType = String(input.event_type || '')
        if (!eventType) return { data: null, error: 'event_type is required' }
        const event: Record<string, unknown> = { user_id: input.user_id, device_id: input.device_id, event_type: eventType }
        if (input.event_properties && typeof input.event_properties === 'object') event.event_properties = input.event_properties
        if (input.user_properties && typeof input.user_properties === 'object') event.user_properties = input.user_properties
        if (input.time) event.time = Number(input.time)
        else event.time = Date.now()
        if (input.session_id) event.session_id = Number(input.session_id)
        if (input.platform) event.platform = String(input.platform)
        if (input.country) event.country = String(input.country)
        if (input.region) event.region = String(input.region)
        if (input.city) event.city = String(input.city)
        const body: Record<string, unknown> = { api_key: apiKey, events: [event] }
        try {
          const response = await fetchWithoutRedirects(`${AMPLITUDE_BASE}/httpapi`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const text = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Amplitude API error ${response.status}`
            return { data, error: text, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { ok: true, response: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Amplitude request failed' } }
      },
    },
    list_user_activity: {
      name: 'Get User Activity',
      description: 'Get recent activity for a user (by user_id or device_id)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        const secretKey = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).secret_key || '')
        if (!apiKey || !secretKey) return { data: null, error: 'Amplitude API key and secret key are required' }
        const userId = String(input.user_id || '')
        const deviceId = String(input.device_id || '')
        if (!userId && !deviceId) return { data: null, error: 'user_id or device_id is required' }
        const limit = clampPageSize(Number(input.limit || 100), { fallback: 100, max: 1000 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (userId) params.set('user', userId)
        if (deviceId) params.set('device_id', deviceId)
        try {
          const response = await fetchWithoutRedirects(`${AMPLITUDE_BASE}/useractivity?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:${secretKey}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const text = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Amplitude API error ${response.status}`
            return { data, error: text, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { events: (data as Record<string, unknown>).events || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Amplitude request failed' } }
      },
    },
    list_user_properties: {
      name: 'Get User Properties',
      description: 'Get the most recent user properties for a user',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const apiKey = String(ctx.auth.apiKey || ctx.auth.username || '')
        const secretKey = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).secret_key || '')
        if (!apiKey || !secretKey) return { data: null, error: 'Amplitude API key and secret key are required' }
        const userId = String(input.user_id || '')
        const deviceId = String(input.device_id || '')
        if (!userId && !deviceId) return { data: null, error: 'user_id or device_id is required' }
        const params = new URLSearchParams()
        if (userId) params.set('user', userId)
        if (deviceId) params.set('device_id', deviceId)
        try {
          const response = await fetchWithoutRedirects(`${AMPLITUDE_BASE}/userproperty?${params.toString()}`, {
            method: 'GET',
            headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:${secretKey}`).toString('base64'), Accept: 'application/json' },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const text = typeof (data as Record<string, unknown>)?.message === 'string' ? String((data as Record<string, unknown>).message) : `Amplitude API error ${response.status}`
            return { data, error: text, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { userProperties: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Amplitude request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const apiKey = String(ctx.auth.apiKey || '')
    const secretKey = String(ctx.auth.password || (ctx.auth as Record<string, unknown>).secret_key || '')
    if (!apiKey || !secretKey) return false
    try {
      // Use the smallest possible request to verify credentials (today's date window).
      const today = new Date().toISOString().slice(0, 10)
      const response = await fetchWithoutRedirects(`${AMPLITUDE_BASE}/export?start=${today}&end=${today}`, {
        headers: { Authorization: 'Basic ' + Buffer.from(`${apiKey}:${secretKey}`).toString('base64'), Accept: 'application/json' },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok || response.status === 400 // 400 is "no events for today" — still proves auth.
    } catch (probeError) { recordProbeFailure('amplitude', probeError); return false }
  },
}

export default amplitudeConnector
