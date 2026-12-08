import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * RingCentral connector — uses a Bearer OAuth2 access token.
 * API: https://developers.ringcentral.com/
 *
 * The platform replaces the `~` placeholder with the current extension ID
 * and account ID (~ is itself a synonym for the default account in the
 * call-log API).
 */
const RINGCENTRAL_BASE = 'https://platform.ringcentral.com'

function ringcentralToken(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function ringcentralHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function ringcentralError(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  if (obj?.errorCode && typeof obj.errorCode === 'string') return obj.errorCode
  return `RingCentral API error ${status}`
}

const ringcentralConnector: ConnectorDefinition = {
  key: 'ringcentral',
  name: 'RingCentral',
  operations: {
    list_calls: {
      name: 'List Calls',
      description: 'List call-log records for the current extension',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ringcentralToken(ctx)
        if (!token) return { data: null, error: 'RingCentral access token is required' }
        const perPage = clampPageSize(Number(input.per_page || 100), { fallback: 100, max: 1000 })
        const params = new URLSearchParams({ perPage: String(perPage) })
        if (input.page) params.set('page', String(input.page))
        if (input.date_from) params.set('dateFrom', String(input.date_from))
        if (input.date_to) params.set('dateTo', String(input.date_to))
        if (input.direction) params.set('direction', String(input.direction))
        try {
          const response = await fetchWithoutRedirects(`${RINGCENTRAL_BASE}/restapi/v1.0/account/~/extension/~/call-log?${params.toString()}`, {
            method: 'GET',
            headers: ringcentralHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: ringcentralError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { records: (data as Record<string, unknown>).records || [], navigation: (data as Record<string, unknown>).navigation || {}, paging: (data as Record<string, unknown>).paging || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'RingCentral request failed' } }
      },
    },
    get_call: {
      name: 'Get Call',
      description: 'Get a single call-log record by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ringcentralToken(ctx)
        if (!token) return { data: null, error: 'RingCentral access token is required' }
        const callId = String(input.call_id || '')
        if (!callId) return { data: null, error: 'call_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${RINGCENTRAL_BASE}/restapi/v1.0/account/~/extension/~/call-log/${encodeURIComponent(callId)}`, {
            method: 'GET',
            headers: ringcentralHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: ringcentralError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { call: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'RingCentral request failed' } }
      },
    },
    list_messages: {
      name: 'List Messages',
      description: 'List messages in the current extension message store',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ringcentralToken(ctx)
        if (!token) return { data: null, error: 'RingCentral access token is required' }
        const perPage = clampPageSize(Number(input.per_page || 100), { fallback: 100, max: 1000 })
        const params = new URLSearchParams({ perPage: String(perPage) })
        if (input.page) params.set('page', String(input.page))
        if (input.date_from) params.set('dateFrom', String(input.date_from))
        if (input.date_to) params.set('dateTo', String(input.date_to))
        if (input.message_type) params.set('messageType', String(input.message_type))
        try {
          const response = await fetchWithoutRedirects(`${RINGCENTRAL_BASE}/restapi/v1.0/account/~/extension/~/message-store?${params.toString()}`, {
            method: 'GET',
            headers: ringcentralHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: ringcentralError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { records: (data as Record<string, unknown>).records || [], navigation: (data as Record<string, unknown>).navigation || {}, paging: (data as Record<string, unknown>).paging || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'RingCentral request failed' } }
      },
    },
    send_sms: {
      name: 'Send SMS',
      description: 'Send an SMS from the current extension. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ringcentralToken(ctx)
        if (!token) return { data: null, error: 'RingCentral access token is required' }
        const from = String(input.from || '')
        if (!from) return { data: null, error: 'from (sending phone number) is required' }
        const to = input.to
        if (!to || (typeof to !== 'string' && !Array.isArray(to))) return { data: null, error: 'to (recipient phone number or array) is required' }
        const text = String(input.text || '')
        if (!text) return { data: null, error: 'text is required' }
        const body: Record<string, unknown> = { from: { phoneNumber: from }, text }
        body.to = Array.isArray(to) ? to.map(t => ({ phoneNumber: String(t) })) : [{ phoneNumber: String(to) }]
        try {
          const response = await fetchWithoutRedirects(`${RINGCENTRAL_BASE}/restapi/v1.0/account/~/extension/~/sms`, {
            method: 'POST',
            headers: ringcentralHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: ringcentralError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { message: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'RingCentral request failed' } }
      },
    },
    list_contacts: {
      name: 'List Contacts',
      description: 'List contacts in the extension address book',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ringcentralToken(ctx)
        if (!token) return { data: null, error: 'RingCentral access token is required' }
        const perPage = clampPageSize(Number(input.per_page || 100), { fallback: 100, max: 1000 })
        const params = new URLSearchParams({ perPage: String(perPage) })
        if (input.page) params.set('page', String(input.page))
        try {
          const response = await fetchWithoutRedirects(`${RINGCENTRAL_BASE}/restapi/v1.0/account/~/extension/~/address-book?${params.toString()}`, {
            method: 'GET',
            headers: ringcentralHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: ringcentralError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { records: (data as Record<string, unknown>).records || [], navigation: (data as Record<string, unknown>).navigation || {}, paging: (data as Record<string, unknown>).paging || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'RingCentral request failed' } }
      },
    },
    list_faxes: {
      name: 'List Faxes',
      description: 'List fax messages in the current extension message store',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ringcentralToken(ctx)
        if (!token) return { data: null, error: 'RingCentral access token is required' }
        const perPage = clampPageSize(Number(input.per_page || 100), { fallback: 100, max: 1000 })
        const params = new URLSearchParams({ perPage: String(perPage), messageType: 'Fax' })
        if (input.page) params.set('page', String(input.page))
        if (input.date_from) params.set('dateFrom', String(input.date_from))
        if (input.date_to) params.set('dateTo', String(input.date_to))
        try {
          const response = await fetchWithoutRedirects(`${RINGCENTRAL_BASE}/restapi/v1.0/account/~/extension/~/message-store?${params.toString()}`, {
            method: 'GET',
            headers: ringcentralHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: ringcentralError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { records: (data as Record<string, unknown>).records || [], navigation: (data as Record<string, unknown>).navigation || {}, paging: (data as Record<string, unknown>).paging || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'RingCentral request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = ringcentralToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${RINGCENTRAL_BASE}/restapi/v1.0/account/~/extension/~/call-log?perPage=1`, {
        headers: ringcentralHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('ringcentral', probeError); return false }
  },
}

export default ringcentralConnector
