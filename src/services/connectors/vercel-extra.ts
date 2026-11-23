import { fetchWithoutRedirects } from './http-client'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Vercel extra operations. Uses an access token. API: https://vercel.com/docs/rest-api/
 */
const BASE = 'https://api.vercel.com/v6'

function vercel_extra_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function vercel_extra_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function vercel_extra_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Vercel Extra API error ${status}`
}

const vercel_extraConnector: ConnectorDefinition = {
  key: 'vercel_extra',
  name: 'Vercel Extra',
  operations: {
    list_deployments: {
      name: 'List Deployments',
      description: 'List deployments for a project',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/deployments`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: vercel_extra_headers(vercel_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: vercel_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Vercel Extra request failed' }
        }
      },
    },
    get_deployment: {
      name: 'Get Deployment',
      description: 'Get a deployment by id',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/deployments/${String(input.deployment_id)}`
        try {
          const response = await fetchWithoutRedirects(url, {
            method: 'GET',
            headers: vercel_extra_headers(vercel_extra_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: vercel_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Vercel Extra request failed' }
        }
      },
    },
    create_deployment: {
      name: 'Create Deployment',
      description: 'Create a new deployment. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = `${BASE}/deployments`
        try {
          const body = JSON.stringify(input.body || input)
          const response = await fetchWithoutRedirects(url, {
            method: 'POST',
            headers: vercel_extra_headers(vercel_extra_token(ctx), true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: vercel_extra_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Vercel Extra request failed' }
        }
      },
    },
  },
}

export default vercel_extraConnector
