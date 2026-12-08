import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Aircall connector — uses HTTP Basic auth with the API ID as the username
 * and the API token as the password. API: https://developer.aircall.io/
 */
const AIRCALL_BASE = 'https://api.aircall.io'

function aircallBasicAuth(ctx: ConnectorContext): string {
  const apiKeyId = String(ctx.auth.apiKey || ctx.auth.username || '')
  const apiToken = String(ctx.auth.apiSecret || ctx.auth.password || ctx.auth.accessToken || '')
  if (!apiKeyId || !apiToken) return ''
  return 'Basic ' + Buffer.from(`${apiKeyId}:${apiToken}`).toString('base64')
}

function aircallHeaders(auth: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: auth, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function aircallError(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  const errors = obj?.errors
  if (Array.isArray(errors) && errors.length > 0 && typeof errors[0] === 'object') {
    const msg = (errors[0] as Record<string, unknown>).message
    if (typeof msg === 'string' && msg) return msg
  }
  return `Aircall API error ${status}`
}

const aircallConnector: ConnectorDefinition = {
  key: 'aircall',
  name: 'Aircall',
  operations: {
    list_calls: {
      name: 'List Calls',
      description: 'List calls in Aircall',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = aircallBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Aircall API ID and API token are required' }
        const perPage = clampPageSize(Number(input.per_page || 20), { fallback: 20, max: 50 })
        const params = new URLSearchParams({ per_page: String(perPage) })
        if (input.page) params.set('page', String(input.page))
        try {
          const response = await fetchWithoutRedirects(`${AIRCALL_BASE}/v1/calls?${params.toString()}`, {
            method: 'GET',
            headers: aircallHeaders(auth),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: aircallError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { calls: (data as Record<string, unknown>).calls || [], meta: (data as Record<string, unknown>).meta || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Aircall request failed' } }
      },
    },
    get_call: {
      name: 'Get Call',
      description: 'Get an Aircall call by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = aircallBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Aircall API ID and API token are required' }
        const callId = String(input.call_id || '')
        if (!callId) return { data: null, error: 'call_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${AIRCALL_BASE}/v1/calls/${encodeURIComponent(callId)}`, {
            method: 'GET',
            headers: aircallHeaders(auth),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: aircallError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { call: (data as Record<string, unknown>).call || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Aircall request failed' } }
      },
    },
    list_contacts: {
      name: 'List Contacts',
      description: 'List Aircall contacts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = aircallBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Aircall API ID and API token are required' }
        const perPage = clampPageSize(Number(input.per_page || 20), { fallback: 20, max: 50 })
        const params = new URLSearchParams({ per_page: String(perPage) })
        if (input.page) params.set('page', String(input.page))
        try {
          const response = await fetchWithoutRedirects(`${AIRCALL_BASE}/v1/contacts?${params.toString()}`, {
            method: 'GET',
            headers: aircallHeaders(auth),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: aircallError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contacts: (data as Record<string, unknown>).contacts || [], meta: (data as Record<string, unknown>).meta || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Aircall request failed' } }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create a contact in Aircall. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = aircallBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Aircall API ID and API token are required' }
        const phoneNumbers = input.phone_numbers
        if (!Array.isArray(phoneNumbers) || phoneNumbers.length === 0) return { data: null, error: 'phone_numbers (array of {phone}) is required' }
        const body: Record<string, unknown> = { phone_numbers: phoneNumbers }
        if (input.first_name) body.first_name = String(input.first_name)
        if (input.last_name) body.last_name = String(input.last_name)
        if (input.company_name) body.company_name = String(input.company_name)
        if (input.email) body.email = String(input.email)
        if (input.description) body.description = String(input.description)
        try {
          const response = await fetchWithoutRedirects(`${AIRCALL_BASE}/v1/contacts`, {
            method: 'POST',
            headers: aircallHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: aircallError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contact: (data as Record<string, unknown>).contact || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Aircall request failed' } }
      },
    },
    list_users: {
      name: 'List Users',
      description: 'List Aircall users',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = aircallBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Aircall API ID and API token are required' }
        const perPage = clampPageSize(Number(input.per_page || 20), { fallback: 20, max: 50 })
        const params = new URLSearchParams({ per_page: String(perPage) })
        if (input.page) params.set('page', String(input.page))
        try {
          const response = await fetchWithoutRedirects(`${AIRCALL_BASE}/v1/users?${params.toString()}`, {
            method: 'GET',
            headers: aircallHeaders(auth),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: aircallError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { users: (data as Record<string, unknown>).users || [], meta: (data as Record<string, unknown>).meta || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Aircall request failed' } }
      },
    },
    list_tags: {
      name: 'List Tags',
      description: 'List Aircall tags',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = aircallBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Aircall API ID and API token are required' }
        try {
          const response = await fetchWithoutRedirects(`${AIRCALL_BASE}/v1/tags`, {
            method: 'GET',
            headers: aircallHeaders(auth),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: aircallError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { tags: (data as Record<string, unknown>).tags || [], meta: (data as Record<string, unknown>).meta || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Aircall request failed' } }
      },
    },
    add_tag_to_call: {
      name: 'Add Tag to Call',
      description: 'Add a tag to an Aircall call. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = aircallBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Aircall API ID and API token are required' }
        const callId = String(input.call_id || '')
        if (!callId) return { data: null, error: 'call_id is required' }
        const tagId = String(input.tag_id || '')
        if (!tagId) return { data: null, error: 'tag_id is required' }
        const body = { tag_id: Number(tagId) }
        try {
          const response = await fetchWithoutRedirects(`${AIRCALL_BASE}/v1/calls/${encodeURIComponent(callId)}/tags`, {
            method: 'POST',
            headers: aircallHeaders(auth, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: aircallError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { call: (data as Record<string, unknown>).call || data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Aircall request failed' } }
      },
    },
    list_numbers: {
      name: 'List Numbers',
      description: 'List Aircall phone numbers',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const auth = aircallBasicAuth(ctx)
        if (!auth) return { data: null, error: 'Aircall API ID and API token are required' }
        try {
          const response = await fetchWithoutRedirects(`${AIRCALL_BASE}/v1/numbers`, {
            method: 'GET',
            headers: aircallHeaders(auth),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: aircallError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { numbers: (data as Record<string, unknown>).numbers || [], meta: (data as Record<string, unknown>).meta || {} } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Aircall request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const auth = aircallBasicAuth(ctx)
    if (!auth) return false
    try {
      const response = await fetchWithoutRedirects(`${AIRCALL_BASE}/v1/calls?per_page=1`, {
        headers: aircallHeaders(auth),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('aircall', probeError); return false }
  },
}

export default aircallConnector
