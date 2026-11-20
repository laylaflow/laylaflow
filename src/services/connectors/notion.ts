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

        const { parent_id, title, content, icon, cover } = input
        if (!parent_id) return { data: null, error: 'parent_id is required' }

        const pageBody: Record<string, unknown> = {
          parent: { type: 'page_id', page_id: parent_id },
          properties: {
            title: {
              title: [{ text: { content: String(title || 'Untitled') } }],
            },
          },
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

        const { database_id, filter, sorts, start_cursor, page_size } = input
        if (!database_id) return { data: null, error: 'database_id is required' }

        const body: Record<string, unknown> = {}
        if (filter) body.filter = filter
        if (sorts) body.sorts = sorts
        if (start_cursor) body.start_cursor = start_cursor
        if (page_size) body.page_size = clampPageSize(page_size, { fallback: 100, max: 100 })

        try {
          const response = await fetchWithoutRedirects(`https://api.notion.com/v1/databases/${database_id}/query`, {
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
          return { data: { results: data.results, hasMore: data.has_more, nextCursor: data.next_cursor } }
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

        const { page_id, properties, archived } = input
        if (!page_id) return { data: null, error: 'page_id is required' }

        const body: Record<string, unknown> = {}
        if (properties) body.properties = properties
        if (archived !== undefined) body.archived = Boolean(archived)

        try {
          const response = await fetchWithoutRedirects(`https://api.notion.com/v1/pages/${page_id}`, {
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
        if (!page_id || !children || !Array.isArray(children)) {
          return { data: null, error: 'page_id and children array are required' }
        }

        try {
          const response = await fetchWithoutRedirects(`https://api.notion.com/v1/blocks/${page_id}/children`, {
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
