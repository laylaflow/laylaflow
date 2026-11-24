import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'
import { recordProbeFailure } from './probe-diagnostics'
/**
 * Notion connector — OAuth2 or Internal Integration Token.
 * API: https://developers.notion.com/reference/intro
 */
const NOTION_VERSION = '2026-03-11'

const notionConnector: ConnectorDefinition = {
  key: 'notion',
  name: 'Notion',
  operations: {
    create_page: {
      name: 'Create Page',
      description: 'Create a new page in Notion. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken || ctx.auth.apiKey
        if (!token) return { data: null, error: 'Notion access token or API key is required' }

        const { parent_id, title, content, icon, cover, parent_type = 'page_id', title_property = 'title', properties } = input
        if (typeof parent_id !== 'string' || !parent_id.trim()) return { data: null, error: 'parent_id is required' }
        if (parent_type !== 'page_id' && parent_type !== 'data_source_id') return { data: null, error: 'parent_type must be page_id or data_source_id' }
        if (typeof title_property !== 'string' || !title_property.trim()) return { data: null, error: 'title_property must be a non-empty property name' }
        if (properties !== undefined && (!properties || typeof properties !== 'object' || Array.isArray(properties))) {
          return { data: null, error: 'properties must be a JSON object when provided' }
        }
        const pageProperties = properties && typeof properties === 'object' && !Array.isArray(properties)
          ? properties as Record<string, unknown>
          : { [title_property]: { title: [{ text: { content: typeof title === 'string' && title.trim() ? title : 'Untitled' } }] } }

        const pageBody: Record<string, unknown> = {
          parent: { [parent_type]: parent_id.trim() },
          properties: pageProperties,
        }
        if (icon) pageBody.icon = icon
        if (cover) pageBody.cover = cover
        if (content) {
          pageBody.children = [
            {
              object: 'block',
              type: 'paragraph',
              paragraph: {
                rich_text: [{ type: 'text', text: { content: String(content) } }],
              },
            },
          ]
        }

        try {
          const response = await fetchWithoutRedirects('https://api.notion.com/v1/pages', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Notion-Version': NOTION_VERSION,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(pageBody),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Notion API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const properties = data.properties && typeof data.properties === 'object' ? data.properties as Record<string, unknown> : {}
          return { data: { pageId: data.id, url: data.url, title: properties.title } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Notion request failed' }
        }
      },
    },
    query_database: {
      name: 'Query Database',
      description: 'Query a Notion database with optional filters',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken || ctx.auth.apiKey
        if (!token) return { data: null, error: 'Notion access token or API key is required' }

        const { database_id, data_source_id, filter, sorts, start_cursor, page_size } = input
        let dataSourceId = String(data_source_id || '').trim()
        if (!dataSourceId && !database_id) return { data: null, error: 'data_source_id or database_id is required' }

        try {
          if (!dataSourceId && database_id) {
            const databaseResponse = await fetchWithoutRedirects(`https://api.notion.com/v1/databases/${encodeURIComponent(String(database_id))}`, {
              method: 'GET',
              headers: { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION },
              signal: ctx.signal ?? AbortSignal.timeout(30000),
            })
            const databaseData = await readBoundedJson(databaseResponse)
            if (!databaseResponse.ok) {
              const message = (databaseData as Record<string, unknown>)?.message as string
              return { data: databaseData, error: message || `Notion API error ${databaseResponse.status}`, ...providerStatusFields(databaseResponse.status, databaseResponse.headers.get('retry-after')) }
            }
            const sources = Array.isArray((databaseData as Record<string, unknown>).data_sources)
              ? (databaseData as Record<string, unknown>).data_sources as Record<string, unknown>[]
              : []
            if (sources.length !== 1 || typeof sources[0]?.id !== 'string') {
              return { data: { database_id, data_sources: sources }, error: 'This database has multiple or no data sources. Pass data_source_id explicitly.' }
            }
            dataSourceId = sources[0].id
          }

          const body: Record<string, unknown> = {}
          if (filter) body.filter = filter
          if (sorts) body.sorts = sorts
          if (start_cursor) body.start_cursor = start_cursor
          if (page_size) body.page_size = clampPageSize(page_size, { fallback: 100, max: 100 })

          const response = await fetchWithoutRedirects(`https://api.notion.com/v1/data_sources/${encodeURIComponent(dataSourceId)}/query`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Notion-Version': NOTION_VERSION,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Notion API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          const nextCursor = typeof data.next_cursor === 'string' && data.next_cursor.length > 0 ? data.next_cursor : undefined
          return { data: { dataSourceId, results: Array.isArray(data.results) ? data.results : [], hasMore: data.has_more === true && Boolean(nextCursor), nextCursor } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Notion request failed' }
        }
      },
    },
    update_page: {
      name: 'Update Page',
      description: 'Update an existing page. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken || ctx.auth.apiKey
        if (!token) return { data: null, error: 'Notion access token or API key is required' }

        const { page_id, properties, archived, in_trash } = input
        if (!page_id) return { data: null, error: 'page_id is required' }

        const body: Record<string, unknown> = {}
        if (properties !== undefined) {
          if (!properties || typeof properties !== 'object' || Array.isArray(properties)) {
            return { data: null, error: 'properties must be a JSON object when provided' }
          }
          body.properties = properties
        }
        if (in_trash !== undefined || archived !== undefined) body.in_trash = Boolean(in_trash ?? archived)

        try {
          const response = await fetchWithoutRedirects(`https://api.notion.com/v1/pages/${encodeURIComponent(String(page_id))}`, {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${token}`,
              'Notion-Version': NOTION_VERSION,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Notion API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { pageId: data.id, url: data.url } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Notion request failed' }
        }
      },
    },
    append_blocks: {
      name: 'Append Blocks',
      description: 'Append content blocks to a page. Writes data — put a Human Approval step before this.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = ctx.auth.accessToken || ctx.auth.apiKey
        if (!token) return { data: null, error: 'Notion access token or API key is required' }

        const { page_id, children } = input
        if (typeof page_id !== 'string' || !page_id.trim() || !Array.isArray(children) || children.length < 1 || children.length > 100) {
          return { data: null, error: 'page_id and a children array containing 1 to 100 blocks are required' }
        }

        try {
          const response = await fetchWithoutRedirects(`https://api.notion.com/v1/blocks/${encodeURIComponent(page_id.trim())}/children`, {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${token}`,
              'Notion-Version': NOTION_VERSION,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ children }),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) {
            const msg = (data as Record<string, unknown>)?.message as string
            return { data, error: msg || `Notion API error ${response.status}`, ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          }
          return { data: { results: data.results } }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Notion request failed' }
        }
      },
    },
  },
  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = ctx.auth.accessToken || ctx.auth.apiKey
    if (!token) return false
    try {
      const response = await fetchWithoutRedirects('https://api.notion.com/v1/users/me', {
        headers: {
          Authorization: `Bearer ${token}`,
          'Notion-Version': NOTION_VERSION,
        },
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      return response.ok
    } catch (probeError) {
      recordProbeFailure('notion', probeError)
      return false
    }
  },
}

export default notionConnector
