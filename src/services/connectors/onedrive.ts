import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'
import { clampPageSize } from './pagination'

import { readBoundedJson } from '@/services/http-utils'

/**
 * OneDrive connector — uses a Microsoft Graph access token. API: https://learn.microsoft.com/en-us/graph/api/drive
 */
const BASE = 'https://graph.microsoft.com/v1.0'

function onedrive_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function onedrive_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function onedrive_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `OneDrive API error ${status}`
}

const onedriveConnector: ConnectorDefinition = {
  key: 'onedrive',
  name: 'OneDrive',
  operations: {
    list_files: {
      name: 'List Files',
      description: 'List files in the user OneDrive',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = onedrive_token(ctx)
        if (!token) return { data: null, error: 'OneDrive API key is required' }
        const url = `${BASE}/me/drive/root/children`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: onedrive_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: onedrive_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'OneDrive request failed' }
        }
      },
    },
    get_file: {
      name: 'Get File',
      description: 'Get file metadata by item id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = onedrive_token(ctx)
        if (!token) return { data: null, error: 'OneDrive API key is required' }
        const url = `${BASE}/me/drive/items/${String(input.item_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: onedrive_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: onedrive_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'OneDrive request failed' }
        }
      },
    },
    create_folder: {
      name: 'Create Folder',
      description: 'Create a new folder. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = onedrive_token(ctx)
        if (!token) return { data: null, error: 'OneDrive API key is required' }
        const url = `${BASE}/me/drive/root/children`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: onedrive_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: onedrive_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'OneDrive request failed' }
        }
      },
    },
  },
}

export default onedriveConnector
