import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * GoHighLevel CRM connector. Uses an OAuth or API access token. API: https://highlevel.stoplight.io/
 */
const BASE = 'https://rest.gohighlevel.com/v1'

function gohighlevel_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function gohighlevel_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function gohighlevel_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `GoHighLevel API error ${status}`
}

const gohighlevelConnector: ConnectorDefinition = {
  key: 'gohighlevel',
  name: 'GoHighLevel',
  operations: {
    list_contacts: {
      name: 'List Contacts',
      description: 'List contacts in GoHighLevel',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = gohighlevel_token(ctx)
        if (!token) return { data: null, error: 'GoHighLevel API key is required' }
        const url = `${BASE}/contacts`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: gohighlevel_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: gohighlevel_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'GoHighLevel request failed' }
        }
      },
    },
    get_contact: {
      name: 'Get Contact',
      description: 'Get a contact by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = gohighlevel_token(ctx)
        if (!token) return { data: null, error: 'GoHighLevel API key is required' }
        const url = `${BASE}/contacts/${String(input.contact_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: gohighlevel_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: gohighlevel_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'GoHighLevel request failed' }
        }
      },
    },
    create_contact: {
      name: 'Create Contact',
      description: 'Create a new contact. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = gohighlevel_token(ctx)
        if (!token) return { data: null, error: 'GoHighLevel API key is required' }
        const url = `${BASE}/contacts`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: gohighlevel_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: gohighlevel_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'GoHighLevel request failed' }
        }
      },
    },
    list_opportunities: {
      name: 'List Opportunities',
      description: 'List opportunities',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = gohighlevel_token(ctx)
        if (!token) return { data: null, error: 'GoHighLevel API key is required' }
        const url = `${BASE}/opportunities`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: gohighlevel_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: gohighlevel_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'GoHighLevel request failed' }
        }
      },
    },
  },

  // Reuses the module's own read-only `list_contacts` call, so endpoint and auth stay in one place.
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    try {
      const result = await gohighlevelConnector.operations.list_contacts.execute(ctx, {})
      if (result.error) { recordProbeFailure('gohighlevel', result.error); return false }
      return true
    } catch (probeError) { recordProbeFailure('gohighlevel', probeError); return false }
  },
}

export default gohighlevelConnector
