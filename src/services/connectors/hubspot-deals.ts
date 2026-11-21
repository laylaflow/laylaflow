import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * HubSpot Deals connector — complements the core hubspot connector with a
 * focused deal surface (list/get/create/update, plus the pipeline, stage and
 * owner lookups a deal workflow needs). Bearer token (Private App) or, when
 * the credential stores an API key, the legacy hapikey query-param fallback.
 * API: https://developers.hubspot.com/docs/api/crm/deals
 */
const HUBSPOT_BASE = 'https://api.hubapi.com'

function hubspotToken(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function hubspotHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function hubspotError(data: unknown, status: number): string {
  const root = data as Record<string, unknown> | null
  const message = root?.message
  if (typeof message === 'string' && message) return message
  const categoryMessage = root?.category && typeof root.category === 'object'
    ? (root.category as Record<string, unknown>).message
    : undefined
  if (typeof categoryMessage === 'string' && categoryMessage) return categoryMessage
  return `HubSpot API error ${status}`
}

/** Apply the legacy hapikey query fallback when the credential is an API key. */
function hubspotUrl(path: string, token: string, input: Record<string, unknown>): string {
  const url = new URL(`${HUBSPOT_BASE}${path}`)
  // If the credential looks like a legacy hapikey (not a Bearer/JWT token), apply it.
  if (!/^(pat|pt|ci)_|^[A-Za-z0-9+/=]{60,}$/.test(token) && token.length > 0 && token.length < 100) {
    url.searchParams.set('hapikey', token)
  }
  if (input.after) url.searchParams.set('after', String(input.after))
  if (input.limit) url.searchParams.set('limit', String(input.limit))
  if (Array.isArray(input.properties)) url.searchParams.set('properties', (input.properties as string[]).join(','))
  if (Array.isArray(input.properties_with_history)) url.searchParams.set('propertiesWithHistory', (input.properties_with_history as string[]).join(','))
  if (input.archived !== undefined) url.searchParams.set('archived', String(Boolean(input.archived)))
  return url.toString()
}

const hubspotDealsConnector: ConnectorDefinition = {
  key: 'hubspot_deals',
  name: 'HubSpot Deals',
  operations: {
    list_deals: {
      name: 'List Deals',
      description: 'List HubSpot deals with optional property projection and pagination cursor',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = hubspotToken(ctx)
        if (!token) return { data: null, error: 'HubSpot access token or API key is required' }
        const limit = clampPageSize(input.limit ?? 10, { fallback: 10, max: 100 })
        const url = hubspotUrl('/crm/v3/objects/deals', token, { ...input, limit })
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: hubspotHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: hubspotError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          const paging = root.paging && typeof root.paging === 'object' ? root.paging as Record<string, unknown> : {}
          const next = paging.next && typeof paging.next === 'object' ? paging.next as Record<string, unknown> : {}
          return { data: { deals: root.results || [], hasMore: Boolean(next.after), nextCursor: typeof next.after === 'string' ? next.after : null } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'HubSpot request failed' }
        }
      },
    },
    get_deal: {
      name: 'Get Deal',
      description: 'Retrieve a single HubSpot deal by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = hubspotToken(ctx)
        if (!token) return { data: null, error: 'HubSpot access token or API key is required' }
        const dealId = String(input.deal_id || input.id || '')
        if (!dealId) return { data: null, error: 'deal_id is required' }
        const url = hubspotUrl(`/crm/v3/objects/deals/${encodeURIComponent(dealId)}`, token, input)
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: hubspotHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: hubspotError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { deal: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'HubSpot request failed' }
        }
      },
    },
    create_deal: {
      name: 'Create Deal',
      description: 'Create a HubSpot deal. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = hubspotToken(ctx)
        if (!token) return { data: null, error: 'HubSpot access token or API key is required' }
        const properties = input.properties
        if (!properties || typeof properties !== 'object') return { data: null, error: 'properties (deal fields as an object) is required' }
        const body: Record<string, unknown> = { properties }
        if (Array.isArray(input.associations)) body.associations = input.associations
        const url = hubspotUrl('/crm/v3/objects/deals', token, input)
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: hubspotHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: hubspotError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { deal: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'HubSpot request failed' }
        }
      },
    },
    update_deal: {
      name: 'Update Deal',
      description: 'Update a HubSpot deal by id. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = hubspotToken(ctx)
        if (!token) return { data: null, error: 'HubSpot access token or API key is required' }
        const dealId = String(input.deal_id || input.id || '')
        if (!dealId) return { data: null, error: 'deal_id is required' }
        const properties = input.properties
        if (!properties || typeof properties !== 'object') return { data: null, error: 'properties (object of fields to update) is required' }
        const url = hubspotUrl(`/crm/v3/objects/deals/${encodeURIComponent(dealId)}`, token, input)
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'PATCH',
            headers: hubspotHeaders(token, true),
            body: JSON.stringify({ properties }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: hubspotError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { deal: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'HubSpot request failed' }
        }
      },
    },
    list_pipelines: {
      name: 'List Pipelines',
      description: 'List HubSpot deal pipelines (objectType=deals)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = hubspotToken(ctx)
        if (!token) return { data: null, error: 'HubSpot access token or API key is required' }
        const url = new URL(`${HUBSPOT_BASE}/crm/v3/pipelines`)
        url.searchParams.set('objectType', String(input.object_type || 'deals'))
        if (!/^(pat|pt|ci)_|^[A-Za-z0-9+/=]{60,}$/.test(token) && token.length > 0 && token.length < 100) {
          url.searchParams.set('hapikey', token)
        }
        if (input.archived !== undefined) url.searchParams.set('archived', String(Boolean(input.archived)))
        try {
          const response = await fetchWithoutRedirects(url.toString(), {
            method: 'GET',
            headers: hubspotHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: hubspotError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { pipelines: root.results || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'HubSpot request failed' }
        }
      },
    },
    list_deal_stages: {
      name: 'List Deal Stages',
      description: 'List the deal stages (pipeline stages) of a HubSpot pipeline',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = hubspotToken(ctx)
        if (!token) return { data: null, error: 'HubSpot access token or API key is required' }
        const pipelineId = String(input.pipeline_id || '')
        if (!pipelineId) return { data: null, error: 'pipeline_id is required' }
        const url = new URL(`${HUBSPOT_BASE}/crm/v3/pipelines/${encodeURIComponent(pipelineId)}/stages`)
        url.searchParams.set('objectType', String(input.object_type || 'deals'))
        if (!/^(pat|pt|ci)_|^[A-Za-z0-9+/=]{60,}$/.test(token) && token.length > 0 && token.length < 100) {
          url.searchParams.set('hapikey', token)
        }
        if (input.archived !== undefined) url.searchParams.set('archived', String(Boolean(input.archived)))
        try {
          const response = await fetchWithoutRedirects(url.toString(), {
            method: 'GET',
            headers: hubspotHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: hubspotError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { stages: root.results || [] } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'HubSpot request failed' }
        }
      },
    },
    list_owners: {
      name: 'List Owners',
      description: 'List HubSpot CRM owners (used to assign deal_owner_id on a deal)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = hubspotToken(ctx)
        if (!token) return { data: null, error: 'HubSpot access token or API key is required' }
        const url = new URL(`${HUBSPOT_BASE}/crm/v3/owners`)
        if (!/^(pat|pt|ci)_|^[A-Za-z0-9+/=]{60,}$/.test(token) && token.length > 0 && token.length < 100) {
          url.searchParams.set('hapikey', token)
        }
        if (input.email) url.searchParams.set('email', String(input.email))
        if (input.after) url.searchParams.set('after', String(input.after))
        if (input.limit) url.searchParams.set('limit', String(clampPageSize(input.limit, { fallback: 100, max: 500 })))
        try {
          const response = await fetchWithoutRedirects(url.toString(), {
            method: 'GET',
            headers: hubspotHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: hubspotError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          const paging = root.paging && typeof root.paging === 'object' ? root.paging as Record<string, unknown> : {}
          const next = paging.next && typeof paging.next === 'object' ? paging.next as Record<string, unknown> : {}
          return { data: { owners: root.results || [], hasMore: Boolean(next.after), nextCursor: typeof next.after === 'string' ? next.after : null } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'HubSpot request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = hubspotToken(ctx)
    if (!token) return false
    try {
      const url = new URL(`${HUBSPOT_BASE}/crm/v3/objects/deals`)
      url.searchParams.set('limit', '1')
      if (!/^(pat|pt|ci)_|^[A-Za-z0-9+/=]{60,}$/.test(token) && token.length > 0 && token.length < 100) {
        url.searchParams.set('hapikey', token)
      }
      const response = await fetchWithoutRedirects(url.toString(), {
        headers: hubspotHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('hubspot_deals', probeError)
      return false
    }
  },
}

export default hubspotDealsConnector
