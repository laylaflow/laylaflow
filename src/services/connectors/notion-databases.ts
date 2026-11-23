import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'

/**
 * Notion Databases connector — complements the core notion connector with a
 * focused surface over Notion's database API (query, list, get, page create,
 * page update, page archive). Bearer token; Notion-Version pinned to the
 * shared header constant the core notion connector uses.
 * API: https://developers.notion.com/reference/database
 */
const NOTION_BASE = 'https://api.notion.com/v1'
const NOTION_VERSION = '2026-03-11'

function notionToken(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function notionHeaders(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION, Accept: 'application/json' }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function notionError(data: unknown, status: number): string {
  const root = data as Record<string, unknown> | null
  const message = root?.message
  if (typeof message === 'string' && message) return message
  return `Notion API error ${status}`
}

const notionDatabasesConnector: ConnectorDefinition = {
  key: 'notion_databases',
  name: 'Notion Databases',
  operations: {
    query_database: {
      name: 'Query Database',
      description: 'Query a Notion database with optional filters and sorts',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = notionToken(ctx)
        if (!token) return { data: null, error: 'Notion access token or API key is required' }
        let dataSourceId = String(input.data_source_id || '').trim()
        const databaseId = String(input.database_id || '').trim()
        if (!dataSourceId && !databaseId) return { data: null, error: 'data_source_id or database_id is required' }
        try {
          if (!dataSourceId && databaseId) {
            const databaseResponse = await fetchWithoutRedirects(`${NOTION_BASE}/databases/${encodeURIComponent(databaseId)}`, {
              method: 'GET',
              headers: notionHeaders(token),
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            })
            const databaseData = await readBoundedJson(databaseResponse)
            if (!databaseResponse.ok) {
              return { data: databaseData, error: notionError(databaseData, databaseResponse.status), ...providerStatusFields(databaseResponse.status, databaseResponse.headers.get('retry-after')) }
            }
            const database = databaseData as Record<string, unknown>
            const sources = Array.isArray(database.data_sources) ? database.data_sources as Record<string, unknown>[] : []
            if (sources.length !== 1 || typeof sources[0]?.id !== 'string') {
              return { data: { databaseId, dataSources: sources }, error: 'This database has multiple or no data sources. Pass data_source_id explicitly.' }
            }
            dataSourceId = sources[0].id
          }

          const body: Record<string, unknown> = {}
          if (input.filter) body.filter = input.filter
          if (input.sorts) body.sorts = input.sorts
          if (input.start_cursor) body.start_cursor = String(input.start_cursor)
          if (input.page_size !== undefined) body.page_size = clampPageSize(input.page_size, { fallback: 100, max: 100 })
          const response = await fetchWithoutRedirects(`${NOTION_BASE}/data_sources/${encodeURIComponent(dataSourceId)}/query`, {
            method: 'POST',
            headers: notionHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: notionError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { dataSourceId, results: root.results || [], hasMore: Boolean(root.has_more), nextCursor: root.next_cursor || null } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Notion request failed' }
        }
      },
    },
    list_databases: {
      name: 'List Databases',
      description: 'List Notion databases shared with the integration (paginated)',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = notionToken(ctx)
        if (!token) return { data: null, error: 'Notion access token or API key is required' }
        const pageSize = clampPageSize(input.page_size, { fallback: 100, max: 100 })
        const params = new URLSearchParams({ page_size: String(pageSize) })
        if (input.start_cursor) params.set('start_cursor', String(input.start_cursor))
        try {
          const response = await fetchWithoutRedirects(`${NOTION_BASE}/databases?${params.toString()}`, {
            method: 'GET',
            headers: notionHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: notionError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { databases: root.results || [], hasMore: Boolean(root.has_more), nextCursor: root.next_cursor || null } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Notion request failed' }
        }
      },
    },
    get_database: {
      name: 'Get Database',
      description: 'Retrieve a Notion database by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = notionToken(ctx)
        if (!token) return { data: null, error: 'Notion access token or API key is required' }
        const databaseId = String(input.database_id || '')
        if (!databaseId) return { data: null, error: 'database_id is required' }
        try {
          const response = await fetchWithoutRedirects(`${NOTION_BASE}/databases/${encodeURIComponent(databaseId)}`, {
            method: 'GET',
            headers: notionHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: notionError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { database: data } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Notion request failed' }
        }
      },
    },
    create_page: {
      name: 'Create Page',
      description: 'Create a new page in a Notion database or as a child of another page. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = notionToken(ctx)
        if (!token) return { data: null, error: 'Notion access token or API key is required' }
        const parentId = String(input.parent_id || '').trim()
        if (!parentId) return { data: null, error: 'parent_id is required (a data source or page id)' }
        let parentType = String(input.parent_type || 'database_id')
        if (!['database_id', 'data_source_id', 'page_id'].includes(parentType)) {
          return { data: null, error: 'parent_type must be database_id, data_source_id, or page_id' }
        }
        let resolvedParentId = parentId
        if (parentType === 'database_id') {
          const databaseResponse = await fetchWithoutRedirects(`${NOTION_BASE}/databases/${encodeURIComponent(parentId)}`, {
            method: 'GET',
            headers: notionHeaders(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const databaseData = await readBoundedJson(databaseResponse)
          if (!databaseResponse.ok) {
            return { data: databaseData, error: notionError(databaseData, databaseResponse.status), ...providerStatusFields(databaseResponse.status, databaseResponse.headers.get('retry-after')) }
          }
          const database = databaseData as Record<string, unknown>
          const sources = Array.isArray(database.data_sources) ? database.data_sources as Record<string, unknown>[] : []
          if (sources.length !== 1 || typeof sources[0]?.id !== 'string') {
            return { data: { databaseId: parentId, dataSources: sources }, error: 'This database has multiple or no data sources. Use parent_type=data_source_id and provide a data source id.' }
          }
          resolvedParentId = sources[0].id
          parentType = 'data_source_id'
        }
        if (input.properties !== undefined && (!input.properties || typeof input.properties !== 'object' || Array.isArray(input.properties))) {
          return { data: null, error: 'properties must be a JSON object when provided' }
        }
        const pageBody: Record<string, unknown> = {
          parent: parentType === 'page_id' ? { page_id: resolvedParentId } : { data_source_id: resolvedParentId },
          properties: input.properties || {},
        }
        if (input.icon) pageBody.icon = input.icon
        if (input.cover) pageBody.cover = input.cover
        if (Array.isArray(input.children)) pageBody.children = input.children
        try {
          const response = await fetchWithoutRedirects(`${NOTION_BASE}/pages`, {
            method: 'POST',
            headers: notionHeaders(token, true),
            body: JSON.stringify(pageBody),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: notionError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { pageId: root.id, url: root.url, archived: root.in_trash } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Notion request failed' }
        }
      },
    },
    update_page: {
      name: 'Update Page',
      description: 'Update properties of a Notion page. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = notionToken(ctx)
        if (!token) return { data: null, error: 'Notion access token or API key is required' }
        const pageId = String(input.page_id || '')
        if (!pageId) return { data: null, error: 'page_id is required' }
        const body: Record<string, unknown> = {}
        if (input.properties !== undefined) {
          if (!input.properties || typeof input.properties !== 'object' || Array.isArray(input.properties)) {
            return { data: null, error: 'properties must be a JSON object when provided' }
          }
          body.properties = input.properties
        }
        if (input.icon) body.icon = input.icon
        if (input.cover) body.cover = input.cover
        if (input.in_trash !== undefined || input.archived !== undefined) body.in_trash = Boolean(input.in_trash ?? input.archived)
        if (Object.keys(body).length === 0) return { data: null, error: 'at least one updatable field is required (properties, icon, cover, in_trash)' }
        try {
          const response = await fetchWithoutRedirects(`${NOTION_BASE}/pages/${encodeURIComponent(pageId)}`, {
            method: 'PATCH',
            headers: notionHeaders(token, true),
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: notionError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { pageId: root.id, url: root.url, archived: root.in_trash } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Notion request failed' }
        }
      },
    },
    archive_page: {
      name: 'Archive Page',
      description: 'Archive (or unarchive) a Notion page. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = notionToken(ctx)
        if (!token) return { data: null, error: 'Notion access token or API key is required' }
        const pageId = String(input.page_id || '')
        if (!pageId) return { data: null, error: 'page_id is required' }
        const archived = input.in_trash !== undefined ? Boolean(input.in_trash) : input.archived === undefined ? true : Boolean(input.archived)
        try {
          const response = await fetchWithoutRedirects(`${NOTION_BASE}/pages/${encodeURIComponent(pageId)}`, {
            method: 'PATCH',
            headers: notionHeaders(token, true),
            body: JSON.stringify({ in_trash: archived }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            return { data, error: notionError(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const root = data as Record<string, unknown>
          return { data: { pageId: root.id, archived: root.in_trash } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Notion request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = notionToken(ctx)
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects(`${NOTION_BASE}/users/me`, {
        headers: notionHeaders(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('notion_databases', probeError)
      return false
    }
  },
}

export default notionDatabasesConnector
