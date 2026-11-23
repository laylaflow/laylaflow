import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Box extra operations. Uses an OAuth access token. API: https://developer.box.com/
 */
const BASE = 'https://api.box.com/2.0'

function box_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function box_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function box_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Box Extra API error ${status}`
}

const box_extraConnector: ConnectorDefinition = {
  key: 'box_extra',
  name: 'Box Extra',
  operations: {
    list_files: {
      name: 'List Files',
      description: 'List files in a folder',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/folders/${String(input.folder_id)}/items`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: box_extra_headers(box_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: box_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Box Extra request failed' }
        }
      },
    },
    get_file: {
      name: 'Get File',
      description: 'Get file metadata by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/files/${String(input.file_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: box_extra_headers(box_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: box_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Box Extra request failed' }
        }
      },
    },
    list_folders: {
      name: 'List Folders',
      description: 'List folders in root',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/folders`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: box_extra_headers(box_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: box_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Box Extra request failed' }
        }
      },
    },
  },
}

export default box_extraConnector
