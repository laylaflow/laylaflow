import { fetchWithoutRedirects } from './http-client'
import { recordProbeFailure } from './probe-diagnostics'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * CircleCI connector — uses a personal API token. API: https://circleci.com/docs/api/v2/
 */
const BASE = 'https://circleci.com/api/v2'

function circle_ci_token(ctx: ConnectorContext): string {
  return String(ctx.auth.apiKey || '')
}

function circle_ci_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers['Circle-Token'] = token
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function circle_ci_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `CircleCI API error ${status}`
}

const circle_ciConnector: ConnectorDefinition = {
  key: 'circle_ci',
  name: 'CircleCI',
  operations: {
    list_pipelines: {
      name: 'List Pipelines',
      description: 'List pipelines for a project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = circle_ci_token(ctx)
        if (!token) return { data: null, error: 'CircleCI API key is required' }
        const url = `${BASE}/project/${String(input.project_slug)}/pipeline`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: circle_ci_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: circle_ci_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'CircleCI request failed' }
        }
      },
    },
    get_pipeline: {
      name: 'Get Pipeline',
      description: 'Get details of a specific pipeline',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = circle_ci_token(ctx)
        if (!token) return { data: null, error: 'CircleCI API key is required' }
        const url = `${BASE}/pipeline/${String(input.pipeline_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: circle_ci_headers(token),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: circle_ci_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'CircleCI request failed' }
        }
      },
    },
    trigger_pipeline: {
      name: 'Trigger Pipeline',
      description: 'Trigger a new pipeline. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const token = circle_ci_token(ctx)
        if (!token) return { data: null, error: 'CircleCI API key is required' }
        const url = `${BASE}/project/${String(input.project_slug)}/pipeline`
        try {
          const body = JSON.stringify(input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: circle_ci_headers(token, true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: circle_ci_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'CircleCI request failed' }
        }
      },
    },
  },

  async testConnection(ctx: ConnectorContext): Promise<boolean> {
    const token = circle_ci_token(ctx)
    if (!token) { recordProbeFailure('circle_ci', 'CircleCI API token is required'); return false }
    try {
      const response = await fetchWithoutRedirects(`${BASE}/me`, {
        method: 'GET',
        headers: circle_ci_headers(token),
        signal: ctx.signal ?? AbortSignal.timeout(10000),
      })
      if (!response.ok) { recordProbeFailure('circle_ci', `CircleCI rejected the credentials (HTTP ${response.status})`); return false }
      return true
    } catch (probeError) { recordProbeFailure('circle_ci', probeError); return false }
  },
}

export default circle_ciConnector
