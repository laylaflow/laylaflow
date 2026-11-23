import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Sentry extra operations. Uses an auth token. API: https://docs.sentry.io/api/
 */
const BASE = 'https://sentry.io/api/0'

function sentry_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function sentry_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function sentry_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Sentry Extra API error ${status}`
}

const sentry_extraConnector: ConnectorDefinition = {
  key: 'sentry_extra',
  name: 'Sentry Extra',
  operations: {
    list_projects: {
      name: 'List Projects',
      description: 'List projects in Sentry',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/projects/`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: sentry_extra_headers(sentry_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: sentry_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Sentry Extra request failed' }
        }
      },
    },
    get_project: {
      name: 'Get Project',
      description: 'Get a project by slug',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/projects/${String(input.organization_slug)}/${String(input.project_slug)}/`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: sentry_extra_headers(sentry_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: sentry_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Sentry Extra request failed' }
        }
      },
    },
    list_issues: {
      name: 'List Issues',
      description: 'List issues for a project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/projects/${String(input.organization_slug)}/${String(input.project_slug)}/issues/`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: sentry_extra_headers(sentry_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: sentry_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Sentry Extra request failed' }
        }
      },
    },
  },
}

export default sentry_extraConnector
