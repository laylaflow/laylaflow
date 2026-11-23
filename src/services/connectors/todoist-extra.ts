import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Todoist extra operations. Uses an API token. API: https://developer.todoist.com/rest/v2/
 */
const BASE = 'https://api.todoist.com/rest/v2'

function todoist_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function todoist_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function todoist_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Todoist Extra API error ${status}`
}

const todoist_extraConnector: ConnectorDefinition = {
  key: 'todoist_extra',
  name: 'Todoist Extra',
  operations: {
    list_projects: {
      name: 'List Projects',
      description: 'List projects in Todoist',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/projects`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: todoist_extra_headers(todoist_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: todoist_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Todoist Extra request failed' }
        }
      },
    },
    get_project: {
      name: 'Get Project',
      description: 'Get a project by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/projects/${String(input.project_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: todoist_extra_headers(todoist_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: todoist_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Todoist Extra request failed' }
        }
      },
    },
    list_tasks: {
      name: 'List Tasks',
      description: 'List active tasks',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/tasks`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: todoist_extra_headers(todoist_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: todoist_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Todoist Extra request failed' }
        }
      },
    },
  },
}

export default todoist_extraConnector
