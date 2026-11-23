import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Webflow connector — uses a Bearer access token.
 * API: https://developers.webflow.com/
 */
const WEBFLOW_BASE = 'https://api.webflow.com'

function webflowToken(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function webflowHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'accept-version': '1.0.0' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function webflowError(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.errMessage && typeof obj.errMessage === 'string') return obj.errMessage
  if (obj?.problem && typeof obj.problem === 'string') return obj.problem
  return `Webflow API error ${status}`
}

const webflowConnector: ConnectorDefinition = {
  key: 'webflow',
  name: 'Webflow',
  operations: {
    list_sites: {
      name: 'List Sites',
      description: 'List Webflow sites accessible to the token',
      async execute(ctx: ConnectorContext, _input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = webflowToken(ctx)
        if (!token) return { data: null, error: 'Webflow access token is required' }
        try {
          const response = await fetchWithoutRedirects(`${WEBFLOW_BASE}/sites`, {
            method: 'GET',
            headers: webflowHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: webflowError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { sites: Array.isArray(data) ? data : (data as Record<string, unknown>).sites || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Webflow request failed' } }
      },
    },
    get_site: {
      name: 'Get Site',
      description: 'Get a Webflow site by ID',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = webflowToken(ctx)
        if (!token) return { data: null, error: 'Webflow access token is required' }
        const siteId = String(input.site_id || '')
        if (!siteId) return { data: null, error: 'site_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${WEBFLOW_BASE}/sites/${encodeURIComponent(siteId)}`, {
            method: 'GET',
            headers: webflowHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: webflowError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { site: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Webflow request failed' } }
      },
    },
    list_collections: {
      name: 'List Collections',
      description: 'List CMS collections in a Webflow site',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = webflowToken(ctx)
        if (!token) return { data: null, error: 'Webflow access token is required' }
        const siteId = String(input.site_id || '')
        if (!siteId) return { data: null, error: 'site_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${WEBFLOW_BASE}/sites/${encodeURIComponent(siteId)}/collections`, {
            method: 'GET',
            headers: webflowHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: webflowError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { collections: Array.isArray(data) ? data : (data as Record<string, unknown>).collections || [] } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Webflow request failed' } }
      },
    },
    list_collection_items: {
      name: 'List Collection Items',
      description: 'List items in a Webflow CMS collection',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = webflowToken(ctx)
        if (!token) return { data: null, error: 'Webflow access token is required' }
        const collectionId = String(input.collection_id || '')
        if (!collectionId) return { data: null, error: 'collection_id is required' }
        const limit = clampPageSize(Number(input.limit || 100), { fallback: 100, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.offset) params.set('offset', String(input.offset))
        try {
          const response = await fetchWithoutRedirects(`${WEBFLOW_BASE}/collections/${encodeURIComponent(collectionId)}/items?${params.toString()}`, {
            method: 'GET',
            headers: webflowHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: webflowError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { items: (data as Record<string, unknown>).items || [], count: (data as Record<string, unknown>).count, limit: (data as Record<string, unknown>).limit, offset: (data as Record<string, unknown>).offset, total: (data as Record<string, unknown>).total } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Webflow request failed' } }
      },
    },
    create_collection_item: {
      name: 'Create Collection Item',
      description: 'Create an item in a Webflow CMS collection. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = webflowToken(ctx)
        if (!token) return { data: null, error: 'Webflow access token is required' }
        const collectionId = String(input.collection_id || '')
        if (!collectionId) return { data: null, error: 'collection_id is required' }
        const fields = input.fields
        if (!fields || typeof fields !== 'object') return { data: null, error: 'fields (object of field name -> value) is required' }
        const body: Record<string, unknown> = { fields }
        if (input.draft !== undefined) (body.fields as Record<string, unknown>)._draft = Boolean(input.draft)
        if (input.archived !== undefined) (body.fields as Record<string, unknown>)._archived = Boolean(input.archived)
        try {
          const response = await fetchWithoutRedirects(`${WEBFLOW_BASE}/collections/${encodeURIComponent(collectionId)}/items`, {
            method: 'POST',
            headers: webflowHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: webflowError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { item: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Webflow request failed' } }
      },
    },
    update_collection_item: {
      name: 'Update Collection Item',
      description: 'Update a Webflow CMS collection item by item ID. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = webflowToken(ctx)
        if (!token) return { data: null, error: 'Webflow access token is required' }
        const collectionId = String(input.collection_id || '')
        if (!collectionId) return { data: null, error: 'collection_id is required' }
        const itemId = String(input.item_id || '')
        if (!itemId) return { data: null, error: 'item_id is required' }
        const fields = input.fields
        if (!fields || typeof fields !== 'object') return { data: null, error: 'fields (object of field name -> value) is required' }
        const body: Record<string, unknown> = { fields }
        if (input.draft !== undefined) (body.fields as Record<string, unknown>)._draft = Boolean(input.draft)
        if (input.archived !== undefined) (body.fields as Record<string, unknown>)._archived = Boolean(input.archived)
        try {
          const response = await fetchWithoutRedirects(`${WEBFLOW_BASE}/collections/${encodeURIComponent(collectionId)}/items/${encodeURIComponent(itemId)}`, {
            method: 'PUT',
            headers: webflowHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: webflowError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { item: data } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Webflow request failed' } }
      },
    },
    delete_collection_item: {
      name: 'Delete Collection Item',
      description: 'Delete a Webflow CMS collection item by item ID. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = webflowToken(ctx)
        if (!token) return { data: null, error: 'Webflow access token is required' }
        const collectionId = String(input.collection_id || '')
        if (!collectionId) return { data: null, error: 'collection_id is required' }
        const itemId = String(input.item_id || '')
        if (!itemId) return { data: null, error: 'item_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${WEBFLOW_BASE}/collections/${encodeURIComponent(collectionId)}/items/${encodeURIComponent(itemId)}`, {
            method: 'DELETE',
            headers: webflowHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          if (!response.ok) {
            const data = await readBoundedJson(response).catch(() => ({}))
            return { data: null, error: webflowError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { deleted: true, collection_id: collectionId, item_id: itemId } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Webflow request failed' } }
      },
    },
    list_orders: {
      name: 'List Orders',
      description: 'List orders for a Webflow site',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = webflowToken(ctx)
        if (!token) return { data: null, error: 'Webflow access token is required' }
        const siteId = String(input.site_id || '')
        if (!siteId) return { data: null, error: 'site_id is required' }
        const limit = clampPageSize(Number(input.limit || 100), { fallback: 100, max: 100 })
        const params = new URLSearchParams({ limit: String(limit) })
        if (input.offset) params.set('offset', String(input.offset))
        if (input.status) params.set('status', String(input.status))
        try {
          const response = await fetchWithoutRedirects(`${WEBFLOW_BASE}/sites/${encodeURIComponent(siteId)}/orders?${params.toString()}`, {
            method: 'GET',
            headers: webflowHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: webflowError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { orders: (data as Record<string, unknown>).orders || [], count: (data as Record<string, unknown>).count, limit: (data as Record<string, unknown>).limit, offset: (data as Record<string, unknown>).offset, total: (data as Record<string, unknown>).total } }
        } catch (err) { return { data: null, error: err instanceof Error ? err.message : 'Webflow request failed' } }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = webflowToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${WEBFLOW_BASE}/sites`, {
        headers: webflowHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) { recordProbeFailure('webflow', probeError); return false }
  },
}

export default webflowConnector
