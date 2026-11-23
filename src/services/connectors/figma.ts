import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Figma design connector. Uses a personal access token. API: https://www.figma.com/developers/api
 */
const BASE = 'https://api.figma.com/v1'

function figma_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function figma_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function figma_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Figma API error ${status}`
}

const figmaConnector: ConnectorDefinition = {
  key: 'figma',
  name: 'Figma',
  operations: {
    get_file: {
      name: 'Get File',
      description: 'Get a Figma file by key',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/files/${String(input.file_key)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: figma_headers(figma_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: figma_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Figma request failed' }
        }
      },
    },
    get_file_nodes: {
      name: 'Get File Nodes',
      description: 'Get specific nodes in a Figma file',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/files/${String(input.file_key)}/nodes`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: figma_headers(figma_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: figma_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Figma request failed' }
        }
      },
    },
    get_images: {
      name: 'Get Images',
      description: 'Export Figma nodes as images',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/images/${String(input.file_key)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: figma_headers(figma_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: figma_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Figma request failed' }
        }
      },
    },
  },
}

export default figmaConnector
