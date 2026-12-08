import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

/**
 * HubSpot connector — supports OAuth2 and Private App Token (API key).
 * CRM API v3: https://developers.hubspot.com/docs/api/crm
 */
const hubspotConnector: ConnectorDefinition = {
  key: 'hubspot',
  name: 'HubSpot',
  operations: {
    create_contact: {
      name: 'Create Contact',
      description: 'Create a CRM contact. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken || ctx.auth.apiKey
        if (!token) return { data: null, error: 'HubSpot Private App or OAuth access token is required' }

        const { email, first_name, last_name, phone, company, ...properties } = input
        const props: Record<string, string> = {}
        if (email) props.email = String(email)
        if (first_name) props.firstname = String(first_name)
        if (last_name) props.lastname = String(last_name)
        if (phone) props.phone = String(phone)
        if (company) props.company = String(company)
        for (const [k, v] of Object.entries(properties)) {
          if (v !== undefined && v !== null) props[k] = String(v)
        }

        try {
          const response = await fetchWithoutRedirects('https://api.hubapi.com/crm/v3/objects/contacts', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ properties: props }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `HubSpot API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { contactId: data.id, properties: data.properties } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'HubSpot request failed' }
        }
      },
    },
    update_deal: {
      name: 'Update Deal',
      description: 'Update a deal stage or properties. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken || ctx.auth.apiKey
        if (!token) return { data: null, error: 'HubSpot Private App or OAuth access token is required' }

        const { deal_id, properties } = input
        if (!deal_id) return { data: null, error: 'deal_id is required' }
        if (!isRecord(properties)) return { data: null, error: 'properties object is required' }

        try {
          const response = await fetchWithoutRedirects(`https://api.hubapi.com/crm/v3/objects/deals/${encodeURIComponent(String(deal_id))}`, {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ properties }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: `HubSpot API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { deal: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'HubSpot request failed' }
        }
      },
    },
    get_contact: {
      name: 'Get Contact',
      description: 'Retrieve a contact by ID or email',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken || ctx.auth.apiKey
        if (!token) return { data: null, error: 'HubSpot Private App or OAuth access token is required' }

        const { contact_id, email } = input
        let url = 'https://api.hubapi.com/crm/v3/objects/contacts'
        if (contact_id) {
          url += `/${encodeURIComponent(String(contact_id))}`
        } else if (email) {
          url += `/${encodeURIComponent(String(email))}?idProperty=email`
        } else {
          return { data: null, error: 'contact_id or email is required' }
        }

        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: `HubSpot API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'HubSpot request failed' }
        }
      },
    },
    list_deals: {
      name: 'List Deals',
      description: 'List deals with optional filters',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken || ctx.auth.apiKey
        if (!token) return { data: null, error: 'HubSpot Private App or OAuth access token is required' }

        const { limit = 10, after, properties: props } = input
        const params = new URLSearchParams({ limit: String(clampPageSize(limit, { fallback: 10, max: 100 })) })
        if (after) params.set('after', String(after))
        if (props && Array.isArray(props)) params.set('properties', (props as string[]).join(','))

        try {
          const response = await fetchWithoutRedirects(`https://api.hubapi.com/crm/v3/objects/deals?${params.toString()}`, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: `HubSpot API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const paging = data.paging && typeof data.paging === 'object' ? data.paging as Record<string, unknown> : {}
          const next = paging.next && typeof paging.next === 'object' ? paging.next as Record<string, unknown> : {}
          const nextCursor = typeof next.after === 'string' && next.after.length > 0 ? next.after : undefined
          return { data: { deals: Array.isArray(data.results) ? data.results : [], hasMore: Boolean(nextCursor), nextCursor } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'HubSpot request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = ctx.auth.accessToken || ctx.auth.apiKey
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://api.hubapi.com/crm/v3/objects/contacts?limit=1', {
        headers: { Authorization: `Bearer ${token}` },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('hubspot', probeError)
      return false
    }
  },
}

export default hubspotConnector
