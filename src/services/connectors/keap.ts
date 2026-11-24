import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Keap (formerly Infusionsoft) CRM connector. Uses an OAuth access token. API: https://developer.infusionsoft.com/
 */
const BASE = 'https://api.infusionsoft.com/crm/rest/v1'

function keap_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function keap_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function keap_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Keap API error ${status}`
}

const keapConnector: ConnectorDefinition = {
  key: 'keap',
  name: 'Keap',
  operations: {
    list_contacts: {
      name: 'List Contacts',
      description: 'List contacts in Keap',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = keap_token(ctx)
        if (!token) return { data: null, error: 'Keap API key is required' }
        const url = `${BASE}/contacts`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: keap_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: keap_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Keap request failed' }
        }
      },
    },
    get_contact: {
      name: 'Get Contact',
      description: 'Get a contact by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = keap_token(ctx)
        if (!token) return { data: null, error: 'Keap API key is required' }
        const url = `${BASE}/contacts/${String(input.contact_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: keap_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: keap_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Keap request failed' }
        }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create a new contact. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = keap_token(ctx)
        if (!token) return { data: null, error: 'Keap API key is required' }
        const url = `${BASE}/contacts`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: keap_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: keap_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Keap request failed' }
        }
      },
    },
    list_tags: {
      name: 'List Tags',
      description: 'List all tags',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = keap_token(ctx)
        if (!token) return { data: null, error: 'Keap API key is required' }
        const url = `${BASE}/tags`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: keap_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: keap_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Keap request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_tags` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await keapConnector.operations.list_tags.execute(ctx, {})
      if (result.error) { recordProbeFailure('keap', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('keap', probeError); return false }
  },
}

export default keapConnector
