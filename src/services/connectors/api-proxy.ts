import { fetchToPublicHost } from './http-client'
import { assertSafeOutboundUrl } from '@/lib/url-safety'
import type { ConnectorDefinition, ConnectorContext, ConnectorResponse } from './types'
import { providerStatusFields } from './provider-error'

import { readBoundedJson } from '@/services/http-utils'

/**
 * Generic API proxy connector for calling any REST API with a Bearer token. User provides the full URL.
 */
const BASE = '' // User-provided base URL

function api_proxy_token(ctx: ConnectorContext): string {
  return String(ctx.auth.accessToken || ctx.auth.apiKey || '')
}

function api_proxy_headers(token: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

function api_proxy_error(data: unknown, status: number): string {
  const obj = data as Record<string, unknown> | undefined
  if (obj?.message && typeof obj.message === 'string') return obj.message
  if (obj?.error && typeof obj.error === 'string') return obj.error
  return `Generic API Proxy API error ${status}`
}

const api_proxyConnector: ConnectorDefinition = {
  key: 'api_proxy',
  name: 'Generic API Proxy',
  operations: {
    get: {
      name: 'GET Request',
      description: 'Make a GET request to any URL',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = String(input.url || '')
        if (!url) return { data: null, error: 'URL is required' }
        try { assertSafeOutboundUrl(url) } catch { return { data: null, error: 'URL must be a public HTTPS URL' } }
        try {
          const response = await fetchToPublicHost(url, {
            method: 'GET',
            headers: api_proxy_headers(api_proxy_token(ctx)),
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: api_proxy_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Generic API Proxy request failed' }
        }
      },
    },
    post: {
      name: 'POST Request',
      description: 'Make a POST request to any URL. Writes data.',
      async execute(ctx: ConnectorContext, input: Record<string, unknown>): Promise<ConnectorResponse> {
        const url = String(input.url || '')
        if (!url) return { data: null, error: 'URL is required' }
        try { assertSafeOutboundUrl(url) } catch { return { data: null, error: 'URL must be a public HTTPS URL' } }
        try {
          const body = JSON.stringify(input.body || input)
          const response = await fetchToPublicHost(url, {
            method: 'POST',
            headers: api_proxy_headers(api_proxy_token(ctx), true),
            body,
            signal: ctx.signal ?? AbortSignal.timeout(30000),
          })
          const data = await readBoundedJson(response)
          if (!response.ok) return { data, error: api_proxy_error(data, response.status), ...providerStatusFields(response.status, response.headers.get('retry-after')) }
          return { data }
        } catch (err) {
          return { data: null, error: err instanceof Error ? err.message : 'Generic API Proxy request failed' }
        }
      },
    },
  },
}

export default api_proxyConnector
