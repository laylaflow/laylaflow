import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * ClickUp extra operations connector. Uses a personal API token. API: https://developer.clickup.com/
 */
const BASE = 'https://api.clickup.com/api/v2'

function clickup_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function clickup_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['X-API-Key'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function clickup_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `ClickUp Extra API error ${status}`
}

const clickup_extraConnector: ConnectorDefinition = {
  key: 'clickup_extra',
  name: 'ClickUp Extra',
  operations: {
    list_spaces: {
      name: 'List Spaces',
      description: 'List spaces for a team',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/team/${String(input.team_id)}/space`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: clickup_extra_headers(clickup_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: clickup_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'ClickUp Extra request failed' }
        }
      },
    },
    list_folders: {
      name: 'List Folders',
      description: 'List folders in a space',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/space/${String(input.space_id)}/folder`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: clickup_extra_headers(clickup_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: clickup_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'ClickUp Extra request failed' }
        }
      },
    },
    list_lists: {
      name: 'List Lists',
      description: 'List lists in a folder',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/folder/${String(input.folder_id)}/list`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: clickup_extra_headers(clickup_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: clickup_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'ClickUp Extra request failed' }
        }
      },
    },
  },
}

export default clickup_extraConnector
