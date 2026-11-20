import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * OneSignal connector — uses the REST API key as a Bearer token and the
 * App ID for per-app resources. API: https://onesignal.com/docs/api
 */
const ONESIGNAL_BASE = 'https://onesignal.com/api/v1'

function onesignalToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function onesignalAppId(ctx: ConnectorContext): string {
  return String(ctx.auth.appId || ctx.auth.app_id || ctx.env.ONESIGNAL_APP_ID || '')
}

function onesignalHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Basic ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function onesignalError(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  const errors = obj?.errors
  if (Array.isArray(errors) && errors.length > 0) {
    const first = errors[0]
    if (typeof first === 'string') return first
    if (first && typeof first === 'object') {
      const msg = (first as Record<string, unknown>).message
      if (typeof msg === 'string' && msg) return msg
    }
  }
  return `OneSignal API error ${status}`
}

const onesignalConnector: ConnectorDefinition = {
  key: 'onesignal',
  name: 'OneSignal',
  operations: {
    list_notifications: {
      name: 'List Notifications',
      description: 'List notifications sent through the OneSignal app',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = onesignalToken(ctx)
        if (!token) return { data: null, error: 'OneSignal REST API key is required' }
        const appId = onesignalAppId(ctx)
        if (!appId) return { data: null, error: 'OneSignal app_id is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 500 })
        const params = new URLSearchParams({ app_id: appId, limit: String(limit) })
        if (input.offset) params.set('offset', String(input.offset))
        try {
          const response = await fetchWithoutRedirects(`${ONESIGNAL_BASE}/notifications?${params.toString()}`, {
            method: 'GET',
            headers: onesignalHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: onesignalError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { notifications: (data as Record<string, unknown>).notifications || [], total: (data as Record<string, unknown>).total_count, offset: (data as Record<string, unknown>).offset, limit: (data as Record<string, unknown>).limit } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'OneSignal request failed' } }
      },
    },
    create_notification: {
      name: 'Create Notification',
      description: 'Send a push notification via OneSignal. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = onesignalToken(ctx)
        if (!token) return { data: null, error: 'OneSignal REST API key is required' }
        const appId = onesignalAppId(ctx)
        if (!appId) return { data: null, error: 'OneSignal app_id is required' }
        const contents = input.contents
        if (!contents || typeof contents !== 'object') return { data: null, error: 'contents (object, e.g. {en: "Hello"}) is required' }
        const body: Record<string, unknown> = { app_id: appId, contents }
        if (input.headings && typeof input.headings === 'object') body.headings = input.headings
        if (input.included_segments && Array.isArray(input.included_segments)) body.included_segments = input.included_segments
        if (input.included_player_ids && Array.isArray(input.included_player_ids)) body.included_player_ids = input.included_player_ids
        if (input.url) body.url = String(input.url)
        if (input.data && typeof input.data === 'object') body.data = input.data
        try {
          const response = await fetchWithoutRedirects(`${ONESIGNAL_BASE}/notifications`, {
            method: 'POST',
            headers: onesignalHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: onesignalError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { notification: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'OneSignal request failed' } }
      },
    },
    get_notification: {
      name: 'Get Notification',
      description: 'Get a OneSignal notification by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = onesignalToken(ctx)
        if (!token) return { data: null, error: 'OneSignal REST API key is required' }
        const appId = onesignalAppId(ctx)
        if (!appId) return { data: null, error: 'OneSignal app_id is required' }
        const notificationId = String(input.notification_id || '')
        if (!notificationId) return { data: null, error: 'notification_id is required' }
        const params = new URLSearchParams({ app_id: appId })
        try {
          const response = await fetchWithoutRedirects(`${ONESIGNAL_BASE}/notifications/${encodeURIComponent(notificationId)}?${params.toString()}`, {
            method: 'GET',
            headers: onesignalHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: onesignalError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { notification: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'OneSignal request failed' } }
      },
    },
    list_devices: {
      name: 'List Devices',
      description: 'List devices (players) registered with the OneSignal app',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = onesignalToken(ctx)
        if (!token) return { data: null, error: 'OneSignal REST API key is required' }
        const appId = onesignalAppId(ctx)
        if (!appId) return { data: null, error: 'OneSignal app_id is required' }
        const limit = clampPageSize(Number(input.limit || 50), { fallback: 50, max: 300 })
        const params = new URLSearchParams({ app_id: appId, limit: String(limit) })
        if (input.offset) params.set('offset', String(input.offset))
        try {
          const response = await fetchWithoutRedirects(`${ONESIGNAL_BASE}/players?${params.toString()}`, {
            method: 'GET',
            headers: onesignalHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: onesignalError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { players: (data as Record<string, unknown>).players || [], total: (data as Record<string, unknown>).total_count, offset: (data as Record<string, unknown>).offset, limit: (data as Record<string, unknown>).limit } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'OneSignal request failed' } }
      },
    },
    add_device: {
      name: 'Add Device',
      description: 'Register a new device (player) with OneSignal. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = onesignalToken(ctx)
        if (!token) return { data: null, error: 'OneSignal REST API key is required' }
        const appId = onesignalAppId(ctx)
        if (!appId) return { data: null, error: 'OneSignal app_id is required' }
        const deviceType = input.device_type
        if (deviceType === undefined || deviceType === null || deviceType === '') return { data: null, error: 'device_type (0=iOS, 1=Android, ...) is required' }
        const body: Record<string, unknown> = { app_id: appId, device_type: Number(deviceType) }
        if (input.identifier) body.identifier = String(input.identifier)
        if (input.language) body.language = String(input.language)
        if (input.tags && typeof input.tags === 'object') body.tags = input.tags
        try {
          const response = await fetchWithoutRedirects(`${ONESIGNAL_BASE}/players`, {
            method: 'POST',
            headers: onesignalHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: onesignalError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { device: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'OneSignal request failed' } }
      },
    },
    list_segments: {
      name: 'List Segments',
      description: 'List segments for the OneSignal app',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = onesignalToken(ctx)
        if (!token) return { data: null, error: 'OneSignal REST API key is required' }
        const appId = onesignalAppId(ctx)
        if (!appId) return { data: null, error: 'OneSignal app_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${ONESIGNAL_BASE}/apps/${encodeURIComponent(appId)}/segments`, {
            method: 'GET',
            headers: onesignalHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: onesignalError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { segments: (data as Record<string, unknown>).segments || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'OneSignal request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = onesignalToken(ctx)
    if (!token) return false
    const appId = onesignalAppId(ctx)
    if (!appId) return false
    try {
      const params = new URLSearchParams({ app_id: appId, limit: '1' })
      const response = await fetchWithoutRedirects(`${ONESIGNAL_BASE}/notifications?${params.toString()}`, {
        headers: onesignalHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('onesignal', probeError); return false }
  },
}

export default onesignalConnector
