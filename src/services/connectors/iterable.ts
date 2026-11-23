import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Iterable connector — uses an API key in the `ApiKey` header.
 * API: https://api.iterable.com/api-docs
 */
const ITERABLE_BASE = 'https://api.iterable.com'

function iterableToken(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || ctx.auth.accessToken || '')
}

function iterableHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { ApiKey: token, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function iterableError(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.msg && typeof obj.msg === 'string') return obj.msg
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Iterable API error ${status}`
}

const iterableConnector: ConnectorDefinition = {
  key: 'iterable',
  name: 'Iterable',
  operations: {
    list_users: {
      name: 'List Users',
      description: 'List users in Iterable',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = iterableToken(ctx)
        if (!token) return { data: null, error: 'Iterable API key is required' }
        const pageSize = clampPageSize(Number(input.page_size || 50), { fallback: 50, max: 500 })
        const params = new URLSearchParams({ pageSize: String(pageSize) })
        if (input.page_number) params.set('pageNumber', String(input.page_number))
        try {
          const response = await fetchWithoutRedirects(`${ITERABLE_BASE}/api/v1/users/getUsers?${params.toString()}`, {
            method: 'GET',
            headers: iterableHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: iterableError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { users: (data as Record<string, unknown>).getUsers || (data as Record<string, unknown>).users || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Iterable request failed' } }
      },
    },
    get_user: {
      name: 'Get User',
      description: 'Get a single Iterable user by email or userId',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = iterableToken(ctx)
        if (!token) return { data: null, error: 'Iterable API key is required' }
        const params = new URLSearchParams()
        if (input.email) params.set('email', String(input.email))
        else if (input.user_id) params.set('userId', String(input.user_id))
        else return { data: null, error: 'email or user_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${ITERABLE_BASE}/api/v1/users/getUser?${params.toString()}`, {
            method: 'GET',
            headers: iterableHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: iterableError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { user: (data as Record<string, unknown>).user || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Iterable request failed' } }
      },
    },
    update_user: {
      name: 'Update User',
      description: 'Create or update an Iterable user. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = iterableToken(ctx)
        if (!token) return { data: null, error: 'Iterable API key is required' }
        const email = String(input.email || '')
        const userId = String(input.user_id || '')
        if (!email && !userId) return { data: null, error: 'email or user_id is required' }
        const body: Record<string, unknown> = {}
        if (email) body.email = email
        if (userId) body.userId = userId
        if (input.data_fields && typeof input.data_fields === 'object') body.dataFields = input.data_fields
        if (input.prefer_user_id !== undefined) body.preferUserId = Boolean(input.prefer_user_id)
        if (input.merge_nested_objects !== undefined) body.mergeNestedObjects = Boolean(input.merge_nested_objects)
        try {
          const response = await fetchWithoutRedirects(`${ITERABLE_BASE}/api/v1/users/update`, {
            method: 'POST',
            headers: iterableHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: iterableError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { response: data || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Iterable request failed' } }
      },
    },
    track_event: {
      name: 'Track Event',
      description: 'Track an event for an Iterable user. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = iterableToken(ctx)
        if (!token) return { data: null, error: 'Iterable API key is required' }
        const eventName = String(input.event_name || '')
        if (!eventName) return { data: null, error: 'event_name is required' }
        const email = String(input.email || '')
        const userId = String(input.user_id || '')
        if (!email && !userId) return { data: null, error: 'email or user_id is required' }
        const body: Record<string, unknown> = { eventName }
        if (email) body.email = email
        if (userId) body.userId = userId
        if (input.data_fields && typeof input.data_fields === 'object') body.dataFields = input.data_fields
        if (input.campaign_id) body.campaignId = Number(input.campaign_id)
        if (input.template_id) body.templateId = Number(input.template_id)
        try {
          const response = await fetchWithoutRedirects(`${ITERABLE_BASE}/api/v1/events/track`, {
            method: 'POST',
            headers: iterableHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: iterableError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { response: data || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Iterable request failed' } }
      },
    },
    list_lists: {
      name: 'List Lists',
      description: 'List Iterable lists',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = iterableToken(ctx)
        if (!token) return { data: null, error: 'Iterable API key is required' }
        try {
          const response = await fetchWithoutRedirects(`${ITERABLE_BASE}/api/v1/lists`, {
            method: 'GET',
            headers: iterableHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: iterableError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { lists: (data as Record<string, unknown>).lists || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Iterable request failed' } }
      },
    },
    add_to_list: {
      name: 'Add to List',
      description: 'Subscribe users to an Iterable list. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = iterableToken(ctx)
        if (!token) return { data: null, error: 'Iterable API key is required' }
        const listId = input.list_id
        if (listId === undefined || listId === null || listId === '') return { data: null, error: 'list_id is required' }
        const body: Record<string, unknown> = { listId: Number(listId) }
        const subscribers = input.subscribers
        if (Array.isArray(subscribers) && subscribers.length > 0) {
          body.subscribers = subscribers
        } else if (input.email) {
          body.subscribers = [{ email: String(input.email) }]
        } else {
          return { data: null, error: 'subscribers (array) or email is required' }
        }
        try {
          const response = await fetchWithoutRedirects(`${ITERABLE_BASE}/api/v1/lists/subscribe`, {
            method: 'POST',
            headers: iterableHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: iterableError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { response: data || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Iterable request failed' } }
      },
    },
    remove_from_list: {
      name: 'Remove from List',
      description: 'Unsubscribe users from an Iterable list. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = iterableToken(ctx)
        if (!token) return { data: null, error: 'Iterable API key is required' }
        const listId = input.list_id
        if (listId === undefined || listId === null || listId === '') return { data: null, error: 'list_id is required' }
        const body: Record<string, unknown> = { listId: Number(listId) }
        const subscribers = input.subscribers
        if (Array.isArray(subscribers) && subscribers.length > 0) {
          body.subscribers = subscribers
        } else if (input.email) {
          body.subscribers = [{ email: String(input.email) }]
        } else {
          return { data: null, error: 'subscribers (array) or email is required' }
        }
        try {
          const response = await fetchWithoutRedirects(`${ITERABLE_BASE}/api/v1/lists/unsubscribe`, {
            method: 'POST',
            headers: iterableHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: iterableError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { response: data || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Iterable request failed' } }
      },
    },
    list_campaigns: {
      name: 'List Campaigns',
      description: 'List Iterable campaigns',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = iterableToken(ctx)
        if (!token) return { data: null, error: 'Iterable API key is required' }
        try {
          const response = await fetchWithoutRedirects(`${ITERABLE_BASE}/api/v1/campaigns`, {
            method: 'GET',
            headers: iterableHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: iterableError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { campaigns: (data as Record<string, unknown>).campaigns || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Iterable request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = iterableToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${ITERABLE_BASE}/api/v1/lists`, {
        headers: iterableHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('iterable', probeError); return false }
  },
}

export default iterableConnector
